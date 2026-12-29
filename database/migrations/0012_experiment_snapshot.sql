-- The snapshot of the experiment's end (docs/spec.md, "סיום הניסוי"). It keeps the rows the result was
-- calculated from, copied by the database itself, so a later price update cannot change a saved snapshot.
BEGIN;

CREATE TABLE experiment_snapshots (
  id serial PRIMARY KEY,
  portfolio_id integer NOT NULL REFERENCES portfolios (id),
  version integer NOT NULL CHECK (version >= 1),
  cutoff timestamptz NOT NULL,
  taken_at timestamptz NOT NULL DEFAULT now(),
  inputs jsonb NOT NULL CHECK (jsonb_typeof(inputs) = 'object'),
  UNIQUE (portfolio_id, version),
  CHECK (taken_at >= cutoff)
);
ALTER TABLE experiment_snapshots ENABLE ROW LEVEL SECURITY;
CREATE POLICY demo_read_only ON experiment_snapshots FOR SELECT TO authenticated USING (true);
REVOKE ALL ON experiment_snapshots FROM anonymous, authenticated;
GRANT SELECT ON experiment_snapshots TO authenticated;

CREATE FUNCTION keep_experiment_snapshots() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'snapshot_is_final' USING ERRCODE = 'check_violation';
END $$;
REVOKE ALL ON FUNCTION keep_experiment_snapshots() FROM PUBLIC;
CREATE TRIGGER keep_experiment_snapshots BEFORE UPDATE OR DELETE OR TRUNCATE ON experiment_snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION keep_experiment_snapshots();

-- The rows as of now, and never later than the cutoff. A preview and a saved snapshot both use this selection.
-- Trades stop before the cutoff; a price or a rate of the cutoff itself still counts.
CREATE FUNCTION experiment_inputs() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH pf AS (
    SELECT *, least(now(), experiment_end) AS t FROM public.portfolios ORDER BY id LIMIT 1
  ), trades AS (
    SELECT e.id, e.recommendation_id, r.scope, r.stock_id, e.side, e.quantity, e.price, e.fx_rate, e.amount_ils,
        e.fee_ils, e.fx_cost_ils, e.cost_model_id, e.revalidated_at, e.confirmed_by_user_at, e.executed_at
      FROM public.executions e
      JOIN public.recommendations r ON r.id = e.recommendation_id
      JOIN pf ON pf.id = r.portfolio_id
      WHERE NOT r.is_synthetic AND e.executed_at >= pf.experiment_start AND e.executed_at < pf.experiment_end AND e.executed_at <= pf.t
  )
  SELECT jsonb_build_object(
    'as_of', pf.t,
    'portfolio', jsonb_build_object('initial_capital', pf.initial_capital, 'experiment_start', pf.experiment_start,
      'experiment_end', pf.experiment_end),
    'scopes', coalesce((SELECT jsonb_agg(jsonb_build_object('scope', s.scope, 'initial_capital', s.initial_capital,
        'review_threshold', s.review_threshold, 'pause_threshold', s.pause_threshold, 'status', s.status) ORDER BY s.id)
      FROM public.scopes s WHERE s.portfolio_id = pf.id), '[]'),
    'executions', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.executed_at, x.id) FROM trades x), '[]'),
    'stocks', coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM public.stocks s
      WHERE s.id IN (SELECT stock_id FROM trades)), '[]'),
    -- The latest row of each source that was read for real; the backend knows which sources it accepts.
    'prices', coalesce((SELECT jsonb_agg(to_jsonb(p)) FROM (
        SELECT DISTINCT ON (stock_id, source) stock_id, price, as_of, source, fetched_at FROM public.prices
        WHERE stock_id IN (SELECT stock_id FROM trades) AND fetched_at IS NOT NULL AND as_of <= pf.t
        ORDER BY stock_id, source, as_of DESC) p), '[]'),
    'fx_rates', coalesce((SELECT jsonb_agg(to_jsonb(f)) FROM (
        SELECT DISTINCT ON (source) rate, as_of, source, fetched_at FROM public.fx_rates
        WHERE pair = 'USD/ILS' AND fetched_at IS NOT NULL AND as_of <= pf.t
        ORDER BY source, as_of DESC) f), '[]'),
    -- A decision made after the cutoff is not part of the snapshot.
    'risk_events', coalesce((SELECT jsonb_agg(jsonb_build_object('scope', s.scope, 'level', v.level, 'drawdown_ils', v.drawdown_ils,
        'triggered_at', v.triggered_at, 'action', v.action,
        'resolved_at', CASE WHEN v.resolved_at <= pf.t THEN v.resolved_at END,
        'resolution_note', CASE WHEN v.resolved_at <= pf.t THEN v.resolution_note END) ORDER BY v.triggered_at, v.id)
      FROM public.risk_events v JOIN public.scopes s ON s.id = v.scope_id
      WHERE s.portfolio_id = pf.id AND v.triggered_at <= pf.t AND v.triggered_at < pf.experiment_end), '[]')
  ) FROM pf
$$;

-- Takes no values from the caller. Each save is a new version; nothing is changed or removed.
CREATE FUNCTION save_experiment_snapshot() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  pf public.portfolios;
  next_version integer;
BEGIN
  IF NOT public.is_agent_operator() THEN RAISE EXCEPTION 'not_operator' USING ERRCODE = 'check_violation'; END IF;
  -- The lock makes two clicks at the same moment wait for each other.
  SELECT * INTO pf FROM public.portfolios ORDER BY id LIMIT 1 FOR UPDATE;
  IF pf.id IS NULL OR now() < pf.experiment_end THEN
    RAISE EXCEPTION 'experiment_not_over' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(max(version), 0) + 1 INTO next_version FROM public.experiment_snapshots WHERE portfolio_id = pf.id;
  IF next_version > 20 THEN RAISE EXCEPTION 'too_many_snapshots' USING ERRCODE = 'check_violation'; END IF;
  INSERT INTO public.experiment_snapshots (portfolio_id, version, cutoff, inputs)
    VALUES (pf.id, next_version, pf.experiment_end, public.experiment_inputs());
  RETURN next_version;
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['experiment_inputs()', 'save_experiment_snapshot()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $$;

COMMIT;
