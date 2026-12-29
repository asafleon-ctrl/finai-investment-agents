-- Agent ג׳ proposes a diversification policy, the user approves or rejects it, and both are kept with their dates.
-- check_execution (0003, 0006) already refuses a purchase unless the latest policy is approved. Here: who may
-- write a policy, and that a saved proposal or decision can no longer be changed or removed.
BEGIN;

-- NOT VALID: rows from before this file are left as they are.
ALTER TABLE diversification_policies ADD CONSTRAINT diversification_policies_decision_dated
  CHECK (status <> 'נדחה' OR decided_at IS NOT NULL) NOT VALID;

-- Deleting a newer proposal would bring an older approval back into force.
CREATE FUNCTION keep_policies() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Only an open proposal can be decided, and the decision does not rewrite what was proposed.
    IF OLD.status = 'הצעה – ממתין לאישור' AND NEW.id = OLD.id AND NEW.portfolio_id = OLD.portfolio_id
        AND NEW.proposed_at = OLD.proposed_at AND NEW.proposed_by = OLD.proposed_by
        AND (OLD.policy IS NULL OR NEW.policy IS NOT DISTINCT FROM OLD.policy) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'policy_is_final' USING ERRCODE = 'check_violation';
END $$;
REVOKE ALL ON FUNCTION keep_policies() FROM PUBLIC;
CREATE TRIGGER keep_policy_rows BEFORE UPDATE ON diversification_policies
  FOR EACH ROW EXECUTE FUNCTION keep_policies();
CREATE TRIGGER keep_policy_history BEFORE DELETE OR TRUNCATE ON diversification_policies
  FOR EACH STATEMENT EXECUTE FUNCTION keep_policies();

-- What a policy must hold to be saved or approved. Percentages are of each scope's initial capital.
-- coalesce: a missing field makes a comparison NULL, which must count as invalid.
CREATE FUNCTION is_valid_policy(p jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  stock numeric; sector numeric; fewest numeric; most numeric;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object'
      OR jsonb_typeof(p -> 'max_stock_pct') IS DISTINCT FROM 'number' OR jsonb_typeof(p -> 'max_sector_pct') IS DISTINCT FROM 'number'
      OR jsonb_typeof(p -> 'min_holdings') IS DISTINCT FROM 'number' OR jsonb_typeof(p -> 'max_holdings') IS DISTINCT FROM 'number'
      OR jsonb_typeof(p -> 'rationale') IS DISTINCT FROM 'string' THEN
    RETURN false;
  END IF;
  stock := (p ->> 'max_stock_pct')::numeric; sector := (p ->> 'max_sector_pct')::numeric;
  fewest := (p ->> 'min_holdings')::numeric; most := (p ->> 'max_holdings')::numeric;
  -- Under 100% per stock: the profile asks not to put all the money in one stock.
  RETURN stock > 0 AND stock < 100 AND sector >= stock AND sector <= 100
    AND fewest >= 1 AND most >= fewest AND most <= 30 AND fewest = trunc(fewest) AND most = trunc(most)
    AND length(btrim(p ->> 'rationale')) BETWEEN 1 AND 2000 AND length(p::text) <= 5000;
END $$;
REVOKE ALL ON FUNCTION is_valid_policy(jsonb) FROM PUBLIC;

-- A new proposal blocks purchases until it is approved, because the latest policy decides.
CREATE FUNCTION propose_policy(p_policy jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  pf integer;
  new_id integer;
BEGIN
  IF NOT public.is_agent_operator() THEN RAISE EXCEPTION 'not_operator' USING ERRCODE = 'check_violation'; END IF;
  IF NOT public.is_valid_policy(p_policy) THEN RAISE EXCEPTION 'bad_policy' USING ERRCODE = 'check_violation'; END IF;
  -- The same lock as check_execution, so a purchase and a new proposal wait for each other.
  SELECT id INTO pf FROM public.portfolios ORDER BY id LIMIT 1 FOR UPDATE;
  IF (SELECT count(*) FROM public.diversification_policies
      WHERE portfolio_id = pf AND proposed_at > now() - interval '24 hours') >= 5 THEN
    RAISE EXCEPTION 'daily_limit' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO public.diversification_policies (portfolio_id, policy, proposed_at)
    VALUES (pf, p_policy, now()) RETURNING id INTO new_id;
  RETURN new_id;
END $$;

CREATE FUNCTION decide_policy(p_id integer, p_answer text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  pf integer;
  latest public.diversification_policies;
BEGIN
  IF NOT public.is_agent_operator() THEN RAISE EXCEPTION 'not_operator' USING ERRCODE = 'check_violation'; END IF;
  IF p_answer IS NULL OR p_answer NOT IN ('אושר', 'נדחה') THEN RAISE EXCEPTION 'bad_answer' USING ERRCODE = 'check_violation'; END IF;
  SELECT id INTO pf FROM public.portfolios ORDER BY id LIMIT 1 FOR UPDATE;
  SELECT * INTO latest FROM public.diversification_policies WHERE portfolio_id = pf
    ORDER BY proposed_at DESC, id DESC LIMIT 1 FOR UPDATE;
  -- The user decides what they saw: if a newer proposal arrived, this one can no longer be decided.
  IF latest.id IS DISTINCT FROM p_id THEN RAISE EXCEPTION 'policy_replaced' USING ERRCODE = 'check_violation'; END IF;
  IF latest.status <> 'הצעה – ממתין לאישור' THEN RAISE EXCEPTION 'already_decided' USING ERRCODE = 'check_violation'; END IF;
  IF p_answer = 'אושר' AND NOT public.is_valid_policy(latest.policy) THEN
    RAISE EXCEPTION 'bad_policy' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.diversification_policies SET status = p_answer, decided_at = now() WHERE id = p_id;
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['propose_policy(jsonb)', 'decide_policy(integer, text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $$;

COMMIT;
