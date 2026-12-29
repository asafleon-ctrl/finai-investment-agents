-- The notification center, saved on the server (PRD §3). The table is from 0001 and nothing wrote to it until now.
-- The database writes the rows by itself: one for every real recommendation, and the execution time on a purchase.
BEGIN;

CREATE UNIQUE INDEX one_notification_per_recommendation ON notifications (recommendation_id) WHERE kind = 'recommendation';

-- A purchase made without opening the notification stays "not opened": no opening time is invented.
-- 0001 required an opening before an execution, so every check on executed_at is replaced.
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'public.notifications'::regclass AND contype = 'c'
    AND (SELECT attnum FROM pg_attribute WHERE attrelid = 'public.notifications'::regclass AND attname = 'executed_at') = ANY (conkey)
  LOOP
    EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE notifications ADD CONSTRAINT notifications_executed_after_sent CHECK (executed_at IS NULL OR executed_at >= sent_at);

CREATE FUNCTION notify_recommendation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO public.notifications (user_id, recommendation_id, kind, title, sent_at)
    SELECT p.user_id, NEW.id, 'recommendation', 'המלצה חדשה: ' || s.name || ' (' || s.ticker || ')', NEW.created_at
    FROM public.portfolios p, public.stocks s WHERE p.id = NEW.portfolio_id AND s.id = NEW.stock_id;
  RETURN NULL;
END $$;
CREATE TRIGGER notify_recommendation AFTER INSERT ON recommendations
  FOR EACH ROW WHEN (NEW.agent_d_decision = 'להמליץ' AND NOT NEW.is_synthetic) EXECUTE FUNCTION notify_recommendation();

-- greatest(): a clock difference must never make a purchase fail here.
CREATE FUNCTION notify_execution() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE public.notifications SET executed_at = greatest(NEW.executed_at, sent_at)
    WHERE recommendation_id = NEW.recommendation_id AND kind = 'recommendation' AND executed_at IS NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER notify_execution AFTER INSERT ON executions FOR EACH ROW EXECUTE FUNCTION notify_execution();

-- The first opening counts; opening again changes nothing.
CREATE FUNCTION mark_notification_opened(p_id integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT public.is_agent_operator() THEN RAISE EXCEPTION 'not_operator' USING ERRCODE = 'check_violation'; END IF;
  UPDATE public.notifications SET opened_at = coalesce(opened_at, greatest(now(), sent_at)) WHERE id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown_notification' USING ERRCODE = 'check_violation'; END IF;
END $$;

REVOKE ALL ON FUNCTION notify_recommendation(), notify_execution(), mark_notification_opened(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mark_notification_opened(integer) TO authenticated;

-- Real recommendations from before this file. They were never opened from the center.
INSERT INTO notifications (user_id, recommendation_id, kind, title, sent_at, executed_at)
  SELECT p.user_id, r.id, 'recommendation', 'המלצה חדשה: ' || s.name || ' (' || s.ticker || ')', r.created_at,
    (SELECT greatest(min(e.executed_at), r.created_at) FROM executions e WHERE e.recommendation_id = r.id HAVING count(*) > 0)
  FROM recommendations r JOIN portfolios p ON p.id = r.portfolio_id JOIN stocks s ON s.id = r.stock_id
  WHERE r.agent_d_decision = 'להמליץ' AND NOT r.is_synthetic
    AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.recommendation_id = r.id AND n.kind = 'recommendation');

COMMIT;
