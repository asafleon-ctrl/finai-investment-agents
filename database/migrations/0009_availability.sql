-- Availability and the fast response window, saved on the server instead of only in the browser.
-- 0007 and 0008 belong to other open pull requests; this file does not depend on them.
BEGIN;

-- The planned end of an absence. Passing it does not make the user available again: only "חזרתי" does (spec §3).
ALTER TABLE app_users ADD COLUMN unavailable_until timestamptz,
  ADD CONSTRAINT app_users_until_only_when_away CHECK (unavailable_until IS NULL OR availability = 'לא זמין');

-- Away: exactly one of p_minutes or p_until. Back: neither.
CREATE FUNCTION set_availability(p_available boolean, p_minutes integer, p_until timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  until_time timestamptz;
BEGIN
  IF NOT public.is_agent_operator() THEN RAISE EXCEPTION 'not_operator' USING ERRCODE = 'check_violation'; END IF;
  IF p_available IS NULL OR num_nonnulls(p_minutes, p_until) <> (CASE WHEN p_available THEN 0 ELSE 1 END) THEN
    RAISE EXCEPTION 'bad_availability' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT p_available THEN
    IF p_minutes NOT BETWEEN 1 AND 1440 THEN RAISE EXCEPTION 'bad_availability' USING ERRCODE = 'check_violation'; END IF;
    until_time := coalesce(p_until, now() + make_interval(mins => p_minutes));
    IF until_time <= now() OR until_time > now() + interval '30 days' THEN
      RAISE EXCEPTION 'bad_availability' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- An absence also ends a fast window: an unavailable user cannot answer quickly.
  UPDATE public.app_users SET availability = CASE WHEN p_available THEN 'זמין' ELSE 'לא זמין' END,
      unavailable_until = until_time,
      fast_window_until = CASE WHEN p_available THEN fast_window_until END
    WHERE id = (SELECT user_id FROM public.portfolios ORDER BY id LIMIT 1);
END $$;

-- NULL turns the window off. It closes by itself: it is open only while fast_window_until is in the future.
CREATE FUNCTION set_fast_window(p_minutes integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  u public.app_users;
BEGIN
  IF NOT public.is_agent_operator() THEN RAISE EXCEPTION 'not_operator' USING ERRCODE = 'check_violation'; END IF;
  IF p_minutes NOT IN (15, 30, 60, 120) THEN RAISE EXCEPTION 'bad_availability' USING ERRCODE = 'check_violation'; END IF;
  -- The lock makes this wait for an absence that is being saved at the same moment.
  SELECT * INTO u FROM public.app_users
    WHERE id = (SELECT user_id FROM public.portfolios ORDER BY id LIMIT 1) FOR UPDATE;
  IF p_minutes IS NOT NULL AND u.availability <> 'זמין' THEN
    RAISE EXCEPTION 'user_unavailable' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.app_users SET fast_window_until = now() + make_interval(mins => p_minutes) WHERE id = u.id;
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['set_availability(boolean, integer, timestamptz)', 'set_fast_window(integer)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $$;

COMMIT;
