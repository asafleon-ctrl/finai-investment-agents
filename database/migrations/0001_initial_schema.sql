-- The schema as it was created in Neon on 2026-12-13, with the access rules of 2026-12-20.
-- Both Neon branches (production and dev) already have it: run this file only on an empty database.
-- The roles `authenticated` and `anonymous` come from the Neon Data API.
BEGIN;

CREATE TABLE app_users (
  id serial PRIMARY KEY,
  display_name text NOT NULL,
  availability text NOT NULL DEFAULT 'זמין' CHECK (availability IN ('זמין', 'לא זמין')),
  response_window_minutes integer NOT NULL DEFAULT 60 CHECK (response_window_minutes >= 1 AND response_window_minutes <= 60),
  fast_window_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  is_synthetic boolean NOT NULL DEFAULT true
);

CREATE TABLE portfolios (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES app_users (id),
  currency text NOT NULL DEFAULT 'ILS',
  initial_capital numeric(12,2) NOT NULL DEFAULT 30000 CHECK (initial_capital = 30000),
  is_simulated boolean NOT NULL DEFAULT true CHECK (is_simulated),
  experiment_start timestamptz NOT NULL,
  experiment_end timestamptz NOT NULL DEFAULT '2026-12-31 22:00:00+00',
  experiment_end_status text NOT NULL DEFAULT 'הצעה – ממתין לאישור'
);

CREATE TABLE scopes (
  id serial PRIMARY KEY,
  portfolio_id integer NOT NULL REFERENCES portfolios (id),
  scope text NOT NULL CHECK (scope IN ('total', 'short', 'medium')),
  initial_capital numeric(12,2) NOT NULL,
  review_threshold numeric(12,2) NOT NULL,
  pause_threshold numeric(12,2) NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'review', 'paused')),
  UNIQUE (portfolio_id, scope)
);

CREATE TABLE stocks (
  id serial PRIMARY KEY,
  ticker text NOT NULL UNIQUE,
  name text NOT NULL,
  market text NOT NULL CHECK (market IN ('IL', 'US')),
  exchange text NOT NULL,
  currency text NOT NULL CHECK (currency IN ('ILS', 'USD'))
);

CREATE TABLE prices (
  id bigserial PRIMARY KEY,
  stock_id integer NOT NULL REFERENCES stocks (id),
  price numeric(12,4) NOT NULL CHECK (price > 0),
  as_of timestamptz NOT NULL,
  source text NOT NULL DEFAULT 'synthetic',
  UNIQUE (stock_id, as_of)
);

CREATE TABLE fx_rates (
  id bigserial PRIMARY KEY,
  pair text NOT NULL DEFAULT 'USD/ILS',
  rate numeric(10,4) NOT NULL,
  as_of timestamptz NOT NULL,
  source text NOT NULL DEFAULT 'synthetic',
  UNIQUE (pair, as_of)
);

CREATE TABLE recommendations (
  id serial PRIMARY KEY,
  portfolio_id integer NOT NULL REFERENCES portfolios (id),
  stock_id integer NOT NULL REFERENCES stocks (id),
  scope text NOT NULL CHECK (scope IN ('short', 'medium')),
  agent_d_decision text NOT NULL CHECK (agent_d_decision IN ('להמליץ', 'להמשיך לעקוב', 'לפסול')),
  agent_a_summary text,
  agent_b_fact text,
  agent_b_interpretation text,
  agent_c_fit text,
  rationale text NOT NULL,
  proposed_quantity integer,
  reference_price numeric(12,4),
  created_at timestamptz NOT NULL,
  response_window_ends timestamptz NOT NULL,
  user_status text NOT NULL DEFAULT 'ממתין' CHECK (user_status IN ('ממתין', 'אושר', 'נדחה', 'פג תוקף')),
  user_decided_at timestamptz,
  CHECK (agent_d_decision = 'להמליץ' OR user_status IN ('ממתין', 'פג תוקף') OR user_status = 'נדחה'),
  CHECK (response_window_ends <= created_at + interval '1 hour')
);

CREATE TABLE executions (
  id serial PRIMARY KEY,
  recommendation_id integer NOT NULL REFERENCES recommendations (id),
  side text NOT NULL CHECK (side IN ('buy', 'sell')),
  quantity integer NOT NULL CHECK (quantity > 0),
  price numeric(12,4) NOT NULL,
  fx_rate numeric(10,4) NOT NULL,
  amount_ils numeric(12,2) NOT NULL,
  revalidated_at timestamptz NOT NULL,
  revalidation_result text NOT NULL CHECK (revalidation_result IN ('תקף', 'לא תקף')),
  confirmed_by_user_at timestamptz NOT NULL,
  executed_at timestamptz NOT NULL,
  is_simulated boolean NOT NULL DEFAULT true CHECK (is_simulated),
  CHECK (revalidated_at <= confirmed_by_user_at AND confirmed_by_user_at <= executed_at)
);

CREATE TABLE holdings (
  id serial PRIMARY KEY,
  portfolio_id integer NOT NULL REFERENCES portfolios (id),
  stock_id integer NOT NULL REFERENCES stocks (id),
  scope text NOT NULL CHECK (scope IN ('short', 'medium')),
  quantity integer NOT NULL CHECK (quantity >= 0),
  avg_cost numeric(12,4) NOT NULL,
  cost_ils numeric(12,2) NOT NULL,
  opened_at timestamptz NOT NULL,
  UNIQUE (portfolio_id, stock_id, scope)
);

CREATE TABLE risk_events (
  id serial PRIMARY KEY,
  scope_id integer NOT NULL REFERENCES scopes (id),
  level integer NOT NULL CHECK (level IN (5, 10)),
  drawdown_ils numeric(12,2) NOT NULL,
  triggered_at timestamptz NOT NULL,
  action text NOT NULL,
  resolved_at timestamptz,
  resolution_note text
);

CREATE TABLE notifications (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES app_users (id),
  recommendation_id integer REFERENCES recommendations (id),
  risk_event_id integer REFERENCES risk_events (id),
  kind text NOT NULL CHECK (kind IN ('recommendation', 'risk', 'execution', 'system')),
  title text NOT NULL,
  sent_at timestamptz NOT NULL,
  opened_at timestamptz,
  executed_at timestamptz,
  CHECK (opened_at IS NULL OR opened_at >= sent_at),
  CHECK (executed_at IS NULL OR (opened_at IS NOT NULL AND executed_at >= opened_at))
);

CREATE TABLE diversification_policies (
  id serial PRIMARY KEY,
  portfolio_id integer NOT NULL REFERENCES portfolios (id),
  proposed_by text NOT NULL DEFAULT 'ג׳',
  status text NOT NULL DEFAULT 'הצעה – ממתין לאישור' CHECK (status IN ('הצעה – ממתין לאישור', 'אושר', 'נדחה')),
  policy jsonb,
  proposed_at timestamptz NOT NULL,
  decided_at timestamptz,
  CHECK (status <> 'הצעה – ממתין לאישור' OR decided_at IS NULL)
);

CREATE TABLE reports (
  id serial PRIMARY KEY,
  portfolio_id integer NOT NULL REFERENCES portfolios (id),
  report_type text NOT NULL CHECK (report_type IN ('short', 'detailed')),
  period_start date NOT NULL,
  period_end date NOT NULL,
  metrics jsonb NOT NULL,
  created_at timestamptz NOT NULL
);

-- Signed-in users may read the shared synthetic portfolio. Nobody may write through the Data API.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['app_users', 'portfolios', 'scopes', 'stocks', 'prices', 'fx_rates', 'recommendations',
    'executions', 'holdings', 'risk_events', 'notifications', 'diversification_policies', 'reports']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY demo_read_only ON %I FOR SELECT TO authenticated USING (true)', t);
    EXECUTE format('GRANT SELECT ON %I TO authenticated', t);
  END LOOP;
END $$;

COMMIT;
