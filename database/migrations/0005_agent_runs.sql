-- Live agent runs: what each agent found, and the only writes the site may make.
-- `authenticated` gets no write access to tables. Writes go through the functions below, which check the caller.
BEGIN;

-- Who may start a paid run and answer its recommendation. Sign-up is open, so being signed in is not enough.
-- Rows hold a Neon Auth user id and are added by hand on each branch (see database/README.md).
CREATE TABLE agent_operators (
  user_sub text PRIMARY KEY,
  added_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE agent_operators ENABLE ROW LEVEL SECURITY;

CREATE TABLE agent_runs (
  id serial PRIMARY KEY,
  portfolio_id integer NOT NULL REFERENCES portfolios (id),
  stock_id integer NOT NULL REFERENCES stocks (id),
  scope text NOT NULL CHECK (scope IN ('short', 'medium')),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  error text,
  -- market data, each agent's full answer, and model usage with its estimated cost
  details jsonb NOT NULL DEFAULT '{}',
  recommendation_id integer UNIQUE REFERENCES recommendations (id),
  CHECK ((status = 'running') = (finished_at IS NULL)),
  CHECK ((status = 'done') = (recommendation_id IS NOT NULL))
);
CREATE UNIQUE INDEX one_running_agent_run ON agent_runs (portfolio_id) WHERE status = 'running';

CREATE TABLE agent_findings (
  id serial PRIMARY KEY,
  run_id integer NOT NULL REFERENCES agent_runs (id),
  agent text NOT NULL CHECK (agent IN ('א׳', 'ב׳')),
  kind text NOT NULL CHECK (kind IN ('עובדה', 'שמועה', 'פרשנות', 'לא ידוע')),
  topic text NOT NULL,
  content text NOT NULL,
  effect text NOT NULL CHECK (effect IN ('חיובית', 'שלילית', 'מעורבת', 'לא ברורה')),
  source_title text,
  source_url text CHECK (source_url ~ '^https://'),
  published_on date,
  collected_at timestamptz NOT NULL,
  -- A fact needs a source that can be opened.
  CHECK (kind <> 'עובדה' OR source_url IS NOT NULL)
);
CREATE INDEX ON agent_findings (run_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['agent_runs', 'agent_findings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY demo_read_only ON %I FOR SELECT TO authenticated USING (true)', t);
    EXECUTE format('GRANT SELECT ON %I TO authenticated', t);
  END LOOP;
END $$;

-- Reads the verified token's claims, which the Data API sets on every request.
-- auth.user_id() is not used: it returned NULL on the first call of each new connection.
CREATE FUNCTION is_agent_operator() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.agent_operators
    WHERE user_sub = nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
$$;

CREATE FUNCTION start_agent_run(p_ticker text, p_scope text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  pf public.portfolios;
  stock integer;
  new_id integer;
BEGIN
  IF NOT public.is_agent_operator() THEN RAISE EXCEPTION 'not_operator' USING ERRCODE = 'check_violation'; END IF;
  -- The lock makes two clicks at the same moment wait for each other.
  SELECT * INTO pf FROM public.portfolios ORDER BY id LIMIT 1 FOR UPDATE;
  SELECT id INTO stock FROM public.stocks WHERE ticker = p_ticker;
  IF pf.id IS NULL OR stock IS NULL THEN RAISE EXCEPTION 'unknown_stock' USING ERRCODE = 'check_violation'; END IF;
  IF (SELECT availability FROM public.app_users WHERE id = pf.user_id) <> 'זמין' THEN
    RAISE EXCEPTION 'user_unavailable' USING ERRCODE = 'check_violation';
  END IF;
  -- A run the server never finished (for example, it restarted) must not block the next one.
  UPDATE public.agent_runs SET status = 'failed', finished_at = now(), error = 'interrupted'
    WHERE portfolio_id = pf.id AND status = 'running' AND started_at < now() - interval '10 minutes';
  IF EXISTS (SELECT 1 FROM public.agent_runs WHERE portfolio_id = pf.id AND status = 'running') THEN
    RAISE EXCEPTION 'already_running' USING ERRCODE = 'check_violation';
  END IF;
  -- Every run costs money, including a failed one.
  IF (SELECT count(*) FROM public.agent_runs WHERE started_at > now() - interval '24 hours') >= 5 THEN
    RAISE EXCEPTION 'daily_limit' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.agent_runs (portfolio_id, stock_id, scope) VALUES (pf.id, stock, p_scope) RETURNING id INTO new_id;
  RETURN new_id;
END $$;

CREATE FUNCTION fail_agent_run(p_run integer, p_error text, p_details jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT public.is_agent_operator() THEN RAISE EXCEPTION 'not_operator' USING ERRCODE = 'check_violation'; END IF;
  UPDATE public.agent_runs SET status = 'failed', finished_at = now(), error = left(p_error, 100), details = coalesce(p_details, '{}')
    WHERE id = p_run AND status = 'running';
END $$;

-- Saves findings, the recommendation and its sources together, or nothing at all.
CREATE FUNCTION finish_agent_run(p_run integer, p_details jsonb, p_findings jsonb, p_recommendation jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  run public.agent_runs;
  prev public.recommendations;
  r record;
  minutes integer;
  rec_id integer;
BEGIN
  IF NOT public.is_agent_operator() THEN RAISE EXCEPTION 'not_operator' USING ERRCODE = 'check_violation'; END IF;
  SELECT * INTO run FROM public.agent_runs WHERE id = p_run AND status = 'running' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'run_not_running' USING ERRCODE = 'check_violation'; END IF;

  INSERT INTO public.agent_findings (run_id, agent, kind, topic, content, effect, source_title, source_url, published_on, collected_at)
    SELECT run.id, f.agent, f.kind, f.topic, f.content, f.effect, f.source_title, f.source_url, f.published_on, now()
    FROM jsonb_to_recordset(p_findings) AS f (agent text, kind text, topic text, content text, effect text,
      source_title text, source_url text, published_on date);

  SELECT response_window_minutes INTO minutes FROM public.app_users u JOIN public.portfolios p ON p.user_id = u.id WHERE p.id = run.portfolio_id;
  -- A new answer about the same stock replaces the agents' earlier one, unless that one was already executed.
  SELECT * INTO prev FROM public.recommendations x
    WHERE x.portfolio_id = run.portfolio_id AND x.stock_id = run.stock_id AND x.scope = run.scope AND NOT x.is_synthetic
      AND NOT EXISTS (SELECT 1 FROM public.executions e WHERE e.recommendation_id = x.id)
      AND NOT EXISTS (SELECT 1 FROM public.recommendations n WHERE n.replaces_id = x.id)
    ORDER BY x.id DESC LIMIT 1 FOR UPDATE;
  UPDATE public.recommendations SET user_status = 'פג תוקף' WHERE id = prev.id AND user_status = 'ממתין';

  SELECT * INTO r FROM jsonb_to_record(p_recommendation) AS x (decision text, a_summary text, b_fact text, b_interpretation text,
    c_fit text, rationale text, action text, quantity integer, price numeric, amount_ils numeric, main_risk text,
    holding_period text, change_conditions text, uncertainty text);
  INSERT INTO public.recommendations (portfolio_id, stock_id, scope, agent_d_decision, agent_a_summary, agent_b_fact, agent_b_interpretation,
      agent_c_fit, rationale, action, proposed_quantity, reference_price, proposed_amount_ils, main_risk, holding_period, change_conditions,
      uncertainty, created_at, response_window_ends, version, replaces_id)
    VALUES (run.portfolio_id, run.stock_id, run.scope, r.decision, r.a_summary, r.b_fact, r.b_interpretation,
      r.c_fit, r.rationale, r.action, r.quantity, r.price, r.amount_ils, r.main_risk, r.holding_period, r.change_conditions,
      r.uncertainty, now(), now() + make_interval(mins => coalesce(minutes, 60)), coalesce(prev.version, 0) + 1, prev.id)
    RETURNING id INTO rec_id;

  INSERT INTO public.recommendation_sources (recommendation_id, title, publisher, url, kind, published_at, collected_at)
    SELECT rec_id, coalesce(f.source_title, f.topic), substring(f.source_url FROM '^https://(?:www\.)?([^/?#]+)'), f.source_url,
      CASE f.kind WHEN 'עובדה' THEN 'עובדה' ELSE 'טענה' END, f.published_on, f.collected_at
    FROM public.agent_findings f WHERE f.run_id = run.id AND f.source_url IS NOT NULL AND f.published_on <= f.collected_at;

  UPDATE public.agent_runs SET status = 'done', finished_at = now(), details = p_details, recommendation_id = rec_id WHERE id = run.id;
  RETURN rec_id;
END $$;

-- The user's answer. Approving records a choice only; it never creates an execution.
CREATE FUNCTION decide_recommendation(p_id integer, p_answer text, p_reason text, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  rec public.recommendations;
BEGIN
  IF NOT public.is_agent_operator() THEN RAISE EXCEPTION 'not_operator' USING ERRCODE = 'check_violation'; END IF;
  IF p_answer IS NULL OR p_answer NOT IN ('אושר', 'נדחה') THEN RAISE EXCEPTION 'bad_answer' USING ERRCODE = 'check_violation'; END IF;
  SELECT * INTO rec FROM public.recommendations WHERE id = p_id AND NOT is_synthetic FOR UPDATE;
  IF NOT FOUND OR rec.agent_d_decision <> 'להמליץ' THEN RAISE EXCEPTION 'nothing_to_decide' USING ERRCODE = 'check_violation'; END IF;
  IF rec.user_status <> 'ממתין' THEN RAISE EXCEPTION 'already_decided' USING ERRCODE = 'check_violation'; END IF;
  IF now() > rec.response_window_ends THEN RAISE EXCEPTION 'window_closed' USING ERRCODE = 'check_violation'; END IF;
  UPDATE public.recommendations SET user_status = p_answer, user_decided_at = now(),
      rejection_reason = CASE p_answer WHEN 'נדחה' THEN p_reason END,
      rejection_note = CASE p_answer WHEN 'נדחה' THEN nullif(left(btrim(p_note), 500), '') END
    WHERE id = p_id;
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['is_agent_operator()', 'start_agent_run(text, text)', 'fail_agent_run(integer, text, jsonb)',
    'finish_agent_run(integer, jsonb, jsonb, jsonb)', 'decide_recommendation(integer, text, text, text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $$;

COMMIT;
