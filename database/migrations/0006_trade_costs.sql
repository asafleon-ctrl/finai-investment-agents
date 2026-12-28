-- Every simulated trade keeps its commission and its currency conversion cost, and both come out of the cash once.
BEGIN;

-- The latest model decides, like the diversification policy. The values stay a proposal until the team approves them.
CREATE TABLE cost_models (
  id serial PRIMARY KEY,
  portfolio_id integer NOT NULL REFERENCES portfolios (id),
  fee_rate numeric(7,6) NOT NULL CHECK (fee_rate >= 0 AND fee_rate < 1),
  fee_min_ils numeric(8,2) NOT NULL CHECK (fee_min_ils >= 0 AND fee_min_ils < 1000),
  fx_cost_rate numeric(7,6) NOT NULL CHECK (fx_cost_rate >= 0 AND fx_cost_rate < 1),
  status text NOT NULL DEFAULT 'הצעה – ממתין לאישור' CHECK (status IN ('הצעה – ממתין לאישור', 'אושר', 'נדחה')),
  proposed_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  CHECK ((status = 'הצעה – ממתין לאישור') = (decided_at IS NULL))
);
ALTER TABLE cost_models ENABLE ROW LEVEL SECURITY;
CREATE POLICY demo_read_only ON cost_models FOR SELECT TO authenticated USING (true);
REVOKE ALL ON cost_models FROM anonymous, authenticated;
GRANT SELECT ON cost_models TO authenticated;

-- The numbers that the screens already showed.
INSERT INTO cost_models (portfolio_id, fee_rate, fee_min_ils, fx_cost_rate) SELECT id, 0.0008, 2, 0.0015 FROM portfolios;

-- Trades from before this file had no costs, so 0 is their true value. cost_model_id stays empty for them.
ALTER TABLE executions
  ADD COLUMN fee_ils numeric(12,2) NOT NULL DEFAULT 0 CHECK (fee_ils >= 0),
  ADD COLUMN fx_cost_ils numeric(12,2) NOT NULL DEFAULT 0 CHECK (fx_cost_ils >= 0),
  ADD COLUMN cost_model_id integer REFERENCES cost_models (id);

-- Same checks as 0003. New: the costs are calculated here, whatever the caller sent, and count in the cash.
CREATE OR REPLACE FUNCTION check_execution() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  rec public.recommendations;
  pf public.portfolios;
  model public.cost_models;
  stock_currency text;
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
  SELECT currency INTO stock_currency FROM public.stocks WHERE id = rec.stock_id;
  IF NEW.fx_rate <> 1 AND stock_currency = 'ILS' THEN
    RAISE EXCEPTION 'fx_rate_on_ils_stock' USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO model FROM public.cost_models WHERE portfolio_id = pf.id ORDER BY proposed_at DESC, id DESC LIMIT 1;
  IF model.status IS DISTINCT FROM 'אושר' THEN
    RAISE EXCEPTION 'cost_model_not_approved' USING ERRCODE = 'check_violation';
  END IF;
  NEW.cost_model_id := model.id;
  NEW.fee_ils := round(greatest(model.fee_min_ils, NEW.amount_ils * model.fee_rate), 2);
  NEW.fx_cost_ils := CASE stock_currency WHEN 'ILS' THEN 0 ELSE round(NEW.amount_ils * model.fx_cost_rate, 2) END;

  SELECT s.initial_capital - coalesce((
      SELECT sum(CASE e.side WHEN 'buy' THEN e.amount_ils ELSE -e.amount_ils END + e.fee_ils + e.fx_cost_ils)
      FROM public.executions e JOIN public.recommendations r ON r.id = e.recommendation_id
      WHERE r.portfolio_id = pf.id AND r.scope = rec.scope), 0)
    INTO cash FROM public.scopes s WHERE s.portfolio_id = pf.id AND s.scope = rec.scope;

  IF NEW.side = 'buy' THEN
    -- The latest policy decides: a new proposal needs a new approval.
    IF (SELECT status FROM public.diversification_policies WHERE portfolio_id = pf.id
        ORDER BY proposed_at DESC, id DESC LIMIT 1) IS DISTINCT FROM 'אושר' THEN
      RAISE EXCEPTION 'policy_not_approved' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM public.scopes WHERE portfolio_id = pf.id AND scope IN ('total', rec.scope) AND status = 'paused') THEN
      RAISE EXCEPTION 'entries_paused' USING ERRCODE = 'check_violation';
    END IF;
    IF cash IS NULL OR NEW.amount_ils + NEW.fee_ils + NEW.fx_cost_ils > cash THEN
      RAISE EXCEPTION 'not_enough_cash' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    SELECT coalesce(sum(CASE e.side WHEN 'buy' THEN e.quantity ELSE -e.quantity END), 0) INTO held
      FROM public.executions e JOIN public.recommendations r ON r.id = e.recommendation_id
      WHERE r.portfolio_id = pf.id AND r.scope = rec.scope AND r.stock_id = rec.stock_id;
    IF NEW.quantity > held THEN
      RAISE EXCEPTION 'not_enough_shares' USING ERRCODE = 'check_violation';
    END IF;
    -- The costs of a very small sale can be higher than what it brings in.
    IF cash IS NULL OR cash + NEW.amount_ils - NEW.fee_ils - NEW.fx_cost_ils < 0 THEN
      RAISE EXCEPTION 'not_enough_cash' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION check_execution() FROM PUBLIC;

COMMIT;
