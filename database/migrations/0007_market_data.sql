-- Real stock prices and USD rates, with their source and the time they were fetched.
-- No row is changed or deleted: the invented rows stay, and the site reads only rows that have fetched_at.
BEGIN;

-- as_of is the moment the price or rate belongs to; fetched_at is when it was read from the source.
ALTER TABLE prices ADD COLUMN fetched_at timestamptz;
ALTER TABLE fx_rates ADD COLUMN fetched_at timestamptz;

-- The source is part of the key, so a real row never writes over an invented one of the same moment.
ALTER TABLE prices DROP CONSTRAINT prices_stock_id_as_of_key,
  ADD CONSTRAINT prices_stock_id_as_of_source_key UNIQUE (stock_id, as_of, source),
  ADD CONSTRAINT prices_real_data CHECK (fetched_at IS NULL OR (source <> 'synthetic' AND price < 'NaN'));
ALTER TABLE fx_rates DROP CONSTRAINT fx_rates_pair_as_of_key,
  ADD CONSTRAINT fx_rates_pair_as_of_source_key UNIQUE (pair, as_of, source),
  ADD CONSTRAINT fx_rates_real_data CHECK (fetched_at IS NULL OR (source <> 'synthetic' AND rate > 0 AND rate < 'NaN'));

-- The only way the site writes market data. The function sets the source and the fetch time itself.
-- p_prices: [{stock_id, price, as_of}], US stocks only. p_fx: {rate, as_of} or null.
CREATE FUNCTION save_market_data(p_prices jsonb, p_fx jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT public.is_agent_operator() THEN RAISE EXCEPTION 'not_operator' USING ERRCODE = 'check_violation'; END IF;
  IF jsonb_array_length(coalesce(p_prices, '[]')) > 5000 THEN
    RAISE EXCEPTION 'too_many_prices' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (
      SELECT 1 FROM jsonb_to_recordset(coalesce(p_prices, '[]')) AS p (stock_id integer, price numeric, as_of timestamptz)
      LEFT JOIN public.stocks s ON s.id = p.stock_id AND s.market = 'US' AND s.currency = 'USD'
      WHERE s.id IS NULL OR p.as_of IS NULL OR p.as_of > now() OR p.price IS NULL OR NOT (p.price > 0 AND p.price < 'NaN')) THEN
    RAISE EXCEPTION 'bad_price' USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.prices (stock_id, price, as_of, source, fetched_at)
    SELECT p.stock_id, p.price, p.as_of, 'Alpha Vantage', now()
    FROM jsonb_to_recordset(coalesce(p_prices, '[]')) AS p (stock_id integer, price numeric, as_of timestamptz)
    ON CONFLICT (stock_id, as_of, source) DO UPDATE SET price = excluded.price, fetched_at = excluded.fetched_at;

  IF jsonb_typeof(p_fx) = 'object' THEN
    -- A missing or impossible value must fail here: NULL would slip through a comparison.
    IF coalesce((p_fx ->> 'rate')::numeric > 0 AND (p_fx ->> 'rate')::numeric < 'NaN'
        AND (p_fx ->> 'as_of')::timestamptz <= now(), false) IS NOT TRUE THEN
      RAISE EXCEPTION 'bad_rate' USING ERRCODE = 'check_violation';
    END IF;
    INSERT INTO public.fx_rates (pair, rate, as_of, source, fetched_at)
      VALUES ('USD/ILS', (p_fx ->> 'rate')::numeric, (p_fx ->> 'as_of')::timestamptz, 'בנק ישראל', now())
      ON CONFLICT (pair, as_of, source) DO UPDATE SET rate = excluded.rate, fetched_at = excluded.fetched_at;
  END IF;
END $$;
REVOKE ALL ON FUNCTION save_market_data(jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION save_market_data(jsonb, jsonb) TO authenticated;

COMMIT;
