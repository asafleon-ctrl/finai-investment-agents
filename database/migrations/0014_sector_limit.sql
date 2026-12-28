-- The sector limit of the approved diversification policy. 0013 already enforces the limit per stock and the number of
-- stocks. This file does not replace any function or trigger; it adds one.
BEGIN;

-- Filled by hand in the database, never by the agents. A stock without a sector cannot be bought.
ALTER TABLE stocks ADD COLUMN sector text CONSTRAINT stocks_sector_not_blank CHECK (btrim(sector) <> '');
UPDATE stocks SET sector = 'טכנולוגיה' WHERE ticker = 'NVDA';

-- Runs after check_execution and check_execution_extra (triggers run by name), under their lock on the portfolio.
CREATE FUNCTION check_execution_sector() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  rec public.recommendations;
  bought_sector text;
  most numeric;
  total numeric;
  held record;
  price numeric;
  rate numeric;
BEGIN
  SELECT * INTO rec FROM public.recommendations WHERE id = NEW.recommendation_id;
  -- A sale is never blocked. An invented recommendation cannot be bought through record_purchase.
  IF NEW.side <> 'buy' OR rec.is_synthetic THEN RETURN NEW; END IF;

  SELECT sector INTO bought_sector FROM public.stocks WHERE id = rec.stock_id;
  IF bought_sector IS NULL THEN RAISE EXCEPTION 'no_sector' USING ERRCODE = 'check_violation'; END IF;
  SELECT (d.policy ->> 'max_sector_pct')::numeric INTO most FROM public.diversification_policies d
    WHERE d.portfolio_id = rec.portfolio_id ORDER BY d.proposed_at DESC, d.id DESC LIMIT 1;
  IF most IS NULL THEN RAISE EXCEPTION 'policy_not_approved' USING ERRCODE = 'check_violation'; END IF;

  total := NEW.quantity * NEW.price * NEW.fx_rate;
  -- What is held in this scope, from real trades only. Invented trades and the holdings table are not counted.
  FOR held IN
    SELECT s.id, s.sector, s.currency, sum(CASE WHEN e.side = 'sell' THEN -e.quantity ELSE e.quantity END) AS quantity
      FROM public.executions e
      JOIN public.recommendations r ON r.id = e.recommendation_id
      JOIN public.stocks s ON s.id = r.stock_id
      WHERE r.portfolio_id = rec.portfolio_id AND r.scope = rec.scope AND NOT r.is_synthetic
      GROUP BY s.id, s.sector, s.currency
      HAVING sum(CASE WHEN e.side = 'sell' THEN -e.quantity ELSE e.quantity END) > 0
  LOOP
    IF held.sector IS NULL THEN RAISE EXCEPTION 'no_sector' USING ERRCODE = 'check_violation'; END IF;
    CONTINUE WHEN held.sector <> bought_sector;
    -- The shares already held of the bought stock are worth what the new ones cost, as in record_purchase.
    IF held.id = rec.stock_id THEN
      total := total + held.quantity * NEW.price * NEW.fx_rate;
      CONTINUE;
    END IF;
    -- Only real rows, and the same 5 days as record_purchase. The backend requires the last close.
    SELECT p.price INTO price FROM public.prices p
      WHERE p.stock_id = held.id AND p.fetched_at IS NOT NULL AND p.as_of <= now() AND p.as_of >= now() - interval '5 days'
      ORDER BY p.as_of DESC, p.fetched_at DESC LIMIT 1;
    rate := 1;
    IF held.currency <> 'ILS' THEN
      SELECT f.rate INTO rate FROM public.fx_rates f
        WHERE f.pair = 'USD/ILS' AND f.fetched_at IS NOT NULL AND f.as_of <= now() AND f.as_of >= now() - interval '5 days'
        ORDER BY f.as_of DESC, f.fetched_at DESC LIMIT 1;
    END IF;
    IF price IS NULL OR rate IS NULL THEN RAISE EXCEPTION 'no_current_price' USING ERRCODE = 'check_violation'; END IF;
    total := total + held.quantity * price * rate;
  END LOOP;

  -- Exactly at the limit is allowed.
  IF total * 100 > most * (SELECT initial_capital FROM public.scopes WHERE portfolio_id = rec.portfolio_id AND scope = rec.scope) THEN
    RAISE EXCEPTION 'over_sector' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_execution_sector BEFORE INSERT ON executions FOR EACH ROW EXECUTE FUNCTION check_execution_sector();

COMMIT;
