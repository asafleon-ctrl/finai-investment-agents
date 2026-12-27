-- Closes gaps in 0003 that the security review found. No table data changes.
BEGIN;

-- In PostgreSQL NaN is larger than every number, so it passed "price > 0" and would have broken the cash check.
ALTER TABLE executions ADD CONSTRAINT executions_not_nan CHECK (price < 'NaN' AND fx_rate < 'NaN' AND amount_ils < 'NaN');
ALTER TABLE scopes ADD CONSTRAINT scopes_not_nan CHECK (initial_capital < 'NaN');
-- An approval must say what was approved and when.
ALTER TABLE diversification_policies ADD CONSTRAINT diversification_policies_approval_complete
  CHECK (status <> 'אושר' OR (policy IS NOT NULL AND decided_at IS NOT NULL));

CREATE FUNCTION check_execution_extra() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  rec public.recommendations;
BEGIN
  SELECT * INTO rec FROM public.recommendations WHERE id = NEW.recommendation_id;
  IF NEW.fx_rate = 1 AND (SELECT currency FROM public.stocks WHERE id = rec.stock_id) = 'USD' THEN
    RAISE EXCEPTION 'fx_rate_missing' USING ERRCODE = 'check_violation';
  END IF;
  -- A 10% event pauses entries until a documented decision closes it, whatever scopes.status says.
  IF NEW.side = 'buy' AND EXISTS (
      SELECT 1 FROM public.risk_events e JOIN public.scopes s ON s.id = e.scope_id
      WHERE s.portfolio_id = rec.portfolio_id AND s.scope IN ('total', rec.scope) AND e.level = 10
        AND (e.resolved_at IS NULL OR coalesce(btrim(e.resolution_note), '') = '')) THEN
    RAISE EXCEPTION 'entries_paused' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION check_execution_extra() FROM PUBLIC;
-- Triggers run in name order, so this one runs after check_execution.
CREATE TRIGGER check_execution_extra BEFORE INSERT ON executions
  FOR EACH ROW EXECUTE FUNCTION check_execution_extra();

-- Deleting a trade would give its cash back and let the recommendation be executed again.
CREATE FUNCTION keep_executions() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'execution_is_final' USING ERRCODE = 'check_violation';
END $$;
REVOKE ALL ON FUNCTION keep_executions() FROM PUBLIC;
CREATE TRIGGER keep_executions BEFORE DELETE OR TRUNCATE ON executions
  FOR EACH STATEMENT EXECUTE FUNCTION keep_executions();

COMMIT;
