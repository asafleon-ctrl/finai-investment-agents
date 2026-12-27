-- The database refuses a simulated trade that breaks the product rules (docs/spec.md, chapters 2-6),
-- even if the backend has a bug. The backend still has to check first and explain the reason to the user.
BEGIN;

ALTER TABLE executions
  DROP CONSTRAINT executions_revalidation_result_check,
  ADD CONSTRAINT executions_revalidation_result_check CHECK (revalidation_result = 'תקף'),
  ADD CONSTRAINT executions_amount_check CHECK (price > 0 AND fx_rate > 0 AND amount_ils = round(quantity * price * fx_rate, 2)),
  ADD CONSTRAINT executions_recommendation_id_key UNIQUE (recommendation_id);

CREATE FUNCTION check_execution() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  rec public.recommendations;
  pf public.portfolios;
  cash numeric;
  held bigint;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'execution_is_final' USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO rec FROM public.recommendations WHERE id = NEW.recommendation_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'recommendation_not_found' USING ERRCODE = 'check_violation';
  END IF;
  -- Locking the portfolio makes two trades at the same moment wait for each other, so cash cannot be spent twice.
  SELECT * INTO pf FROM public.portfolios WHERE id = rec.portfolio_id FOR UPDATE;

  IF rec.agent_d_decision <> 'להמליץ' OR rec.user_status <> 'אושר' THEN
    RAISE EXCEPTION 'recommendation_not_approved' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.recommendations WHERE replaces_id = rec.id) THEN
    RAISE EXCEPTION 'recommendation_replaced' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.side IS DISTINCT FROM (CASE rec.action WHEN 'buy' THEN 'buy' WHEN 'sell' THEN 'sell' WHEN 'reduce' THEN 'sell' END) THEN
    RAISE EXCEPTION 'side_differs_from_recommendation' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.revalidated_at < rec.user_decided_at THEN
    RAISE EXCEPTION 'revalidation_before_approval' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.executed_at > now() OR NEW.executed_at < pf.experiment_start OR NEW.executed_at >= pf.experiment_end THEN
    RAISE EXCEPTION 'outside_experiment' USING ERRCODE = 'check_violation';
  END IF;
  IF (SELECT availability FROM public.app_users WHERE id = pf.user_id) <> 'זמין' THEN
    RAISE EXCEPTION 'user_unavailable' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.fx_rate <> 1 AND (SELECT currency FROM public.stocks WHERE id = rec.stock_id) = 'ILS' THEN
    RAISE EXCEPTION 'fx_rate_on_ils_stock' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.side = 'buy' THEN
    -- The latest policy decides: a new proposal needs a new approval.
    IF (SELECT status FROM public.diversification_policies WHERE portfolio_id = pf.id
        ORDER BY proposed_at DESC, id DESC LIMIT 1) IS DISTINCT FROM 'אושר' THEN
      RAISE EXCEPTION 'policy_not_approved' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM public.scopes WHERE portfolio_id = pf.id AND scope IN ('total', rec.scope) AND status = 'paused') THEN
      RAISE EXCEPTION 'entries_paused' USING ERRCODE = 'check_violation';
    END IF;
    SELECT s.initial_capital - coalesce((
        SELECT sum(CASE e.side WHEN 'buy' THEN e.amount_ils ELSE -e.amount_ils END)
        FROM public.executions e JOIN public.recommendations r ON r.id = e.recommendation_id
        WHERE r.portfolio_id = pf.id AND r.scope = rec.scope), 0)
      INTO cash FROM public.scopes s WHERE s.portfolio_id = pf.id AND s.scope = rec.scope;
    IF cash IS NULL OR NEW.amount_ils > cash THEN
      RAISE EXCEPTION 'not_enough_cash' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    SELECT coalesce(sum(CASE e.side WHEN 'buy' THEN e.quantity ELSE -e.quantity END), 0) INTO held
      FROM public.executions e JOIN public.recommendations r ON r.id = e.recommendation_id
      WHERE r.portfolio_id = pf.id AND r.scope = rec.scope AND r.stock_id = rec.stock_id;
    IF NEW.quantity > held THEN
      RAISE EXCEPTION 'not_enough_shares' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION check_execution() FROM PUBLIC;

CREATE TRIGGER check_execution BEFORE INSERT OR UPDATE ON executions
  FOR EACH ROW EXECUTE FUNCTION check_execution();

COMMIT;
