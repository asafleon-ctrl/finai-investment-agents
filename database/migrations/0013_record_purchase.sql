-- The only way the site records a simulated purchase: the trade and the holding are saved together, or nothing is.
-- check_execution (0006) and check_execution_extra (0004) still check every trade; this adds what they do not cover.
BEGIN;

-- The moments the price and the rate of a trade belong to. Empty for trades from before this file.
ALTER TABLE executions ADD COLUMN price_as_of timestamptz, ADD COLUMN fx_as_of timestamptz;

-- p_total: what the user saw and confirmed, in ILS and including the costs. Another total is refused, never charged.
-- The price and the rate are read here, so a caller cannot choose them.
CREATE FUNCTION record_purchase(p_recommendation integer, p_quantity integer, p_total numeric) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  rec public.recommendations;
  stock public.stocks;
  price public.prices;
  fx public.fx_rates;
  rate numeric := 1;
  policy record;
  amount numeric;
  trade public.executions;
BEGIN
  IF NOT public.is_agent_operator() THEN RAISE EXCEPTION 'not_operator' USING ERRCODE = 'check_violation'; END IF;
  IF p_quantity IS NULL OR p_quantity < 1 OR p_quantity > 1000000 OR p_total IS NULL THEN
    RAISE EXCEPTION 'bad_purchase' USING ERRCODE = 'check_violation';
  END IF;

  -- The same order of locks as check_execution. A second click waits here, and then finds the first purchase.
  SELECT * INTO rec FROM public.recommendations WHERE id = p_recommendation FOR UPDATE;
  -- An invented recommendation may not lead to a purchase.
  IF NOT FOUND OR rec.is_synthetic OR rec.action IS DISTINCT FROM 'buy' THEN
    RAISE EXCEPTION 'nothing_to_buy' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM 1 FROM public.portfolios WHERE id = rec.portfolio_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.executions WHERE recommendation_id = rec.id) THEN
    RAISE EXCEPTION 'already_bought' USING ERRCODE = 'check_violation';
  END IF;

  -- Only real rows. The backend knows the trading calendar and requires the last close; the 5 days here are a wider
  -- limit for a call that did not go through it.
  SELECT * INTO stock FROM public.stocks WHERE id = rec.stock_id;
  SELECT * INTO price FROM public.prices WHERE stock_id = stock.id AND fetched_at IS NOT NULL AND as_of <= now()
    ORDER BY as_of DESC, fetched_at DESC LIMIT 1;
  IF price.id IS NULL OR price.as_of < now() - interval '5 days' THEN
    RAISE EXCEPTION 'no_current_price' USING ERRCODE = 'check_violation';
  END IF;
  IF stock.currency <> 'ILS' THEN
    SELECT * INTO fx FROM public.fx_rates WHERE pair = 'USD/ILS' AND fetched_at IS NOT NULL AND as_of <= now()
      ORDER BY as_of DESC, fetched_at DESC LIMIT 1;
    IF fx.id IS NULL OR fx.as_of < now() - interval '5 days' THEN
      RAISE EXCEPTION 'no_current_price' USING ERRCODE = 'check_violation';
    END IF;
    rate := fx.rate;
  END IF;

  -- The approved policy, under the lock: two purchases at the same moment cannot pass its limits together.
  SELECT d.status, d.policy AS rules INTO policy FROM public.diversification_policies d WHERE d.portfolio_id = rec.portfolio_id
    ORDER BY d.proposed_at DESC, d.id DESC LIMIT 1;
  IF policy.status IS DISTINCT FROM 'אושר' OR NOT public.is_valid_policy(policy.rules) THEN
    RAISE EXCEPTION 'policy_not_approved' USING ERRCODE = 'check_violation';
  END IF;
  IF (SELECT count(DISTINCT s.id) FROM (SELECT h.stock_id AS id FROM public.holdings h WHERE h.portfolio_id = rec.portfolio_id AND h.quantity > 0
      UNION SELECT stock.id) s) > (policy.rules ->> 'max_holdings')::numeric THEN
    RAISE EXCEPTION 'over_policy' USING ERRCODE = 'check_violation';
  END IF;
  IF (p_quantity + coalesce((SELECT h.quantity FROM public.holdings h
        WHERE h.portfolio_id = rec.portfolio_id AND h.stock_id = stock.id AND h.scope = rec.scope), 0)) * price.price * rate * 100
      > (policy.rules ->> 'max_stock_pct')::numeric
        * (SELECT initial_capital FROM public.scopes WHERE portfolio_id = rec.portfolio_id AND scope = rec.scope) THEN
    RAISE EXCEPTION 'over_policy' USING ERRCODE = 'check_violation';
  END IF;

  -- numeric(12,2) holds less than this. The cash is far smaller, and check_execution compares it exactly.
  amount := round(p_quantity * price.price * rate, 2);
  IF amount >= 1000000000 THEN RAISE EXCEPTION 'not_enough_cash' USING ERRCODE = 'check_violation'; END IF;
  INSERT INTO public.executions (recommendation_id, side, quantity, price, fx_rate, amount_ils, revalidated_at, revalidation_result,
      confirmed_by_user_at, executed_at, price_as_of, fx_as_of)
    VALUES (rec.id, 'buy', p_quantity, price.price, rate, amount, now(), 'תקף', now(), now(), price.as_of, fx.as_of)
    RETURNING * INTO trade;
  -- Raising here takes the trade back too.
  IF trade.amount_ils + trade.fee_ils + trade.fx_cost_ils <> p_total THEN
    RAISE EXCEPTION 'total_changed' USING ERRCODE = 'check_violation';
  END IF;

  -- avg_cost is in the stock's currency. cost_ils is the price of the shares alone, without the costs.
  INSERT INTO public.holdings AS h (portfolio_id, stock_id, scope, quantity, avg_cost, cost_ils, opened_at)
    VALUES (rec.portfolio_id, stock.id, rec.scope, p_quantity, price.price, amount, now())
    ON CONFLICT (portfolio_id, stock_id, scope) DO UPDATE SET
      avg_cost = round((h.quantity * h.avg_cost + excluded.quantity * excluded.avg_cost) / (h.quantity + excluded.quantity), 4),
      cost_ils = h.cost_ils + excluded.cost_ils,
      opened_at = CASE WHEN h.quantity > 0 THEN h.opened_at ELSE excluded.opened_at END,
      quantity = h.quantity + excluded.quantity;
  RETURN trade.id;
END $$;
REVOKE ALL ON FUNCTION record_purchase(integer, integer, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION record_purchase(integer, integer, numeric) TO authenticated;

COMMIT;
