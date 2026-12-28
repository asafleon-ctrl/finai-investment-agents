-- The experiment starts from cash alone. The invented recommendations and everything that came from them (trades,
-- holdings, risk events, notifications, reports) move to the schema sample_archive. Nothing is lost.
-- The Data API does not expose that schema, and no user role may read it.
BEGIN;

-- Waits for a purchase or a snapshot that is being saved, and keeps new ones out until the end.
LOCK TABLE portfolios, recommendations, executions, holdings, risk_events, notifications, reports, recommendation_sources IN SHARE ROW EXCLUSIVE MODE;

-- Holdings do not say which trades they came from, so this must run before the first real trade.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM executions e JOIN recommendations r ON r.id = e.recommendation_id WHERE NOT r.is_synthetic) THEN
    RAISE EXCEPTION 'real_trades_exist' USING ERRCODE = 'check_violation';
  END IF;
END $$;

CREATE SCHEMA sample_archive;
REVOKE ALL ON SCHEMA sample_archive FROM PUBLIC;
CREATE TABLE sample_archive.recommendations AS SELECT * FROM recommendations WHERE is_synthetic;
CREATE TABLE sample_archive.recommendation_sources AS
  SELECT * FROM recommendation_sources WHERE recommendation_id IN (SELECT id FROM sample_archive.recommendations);
-- There was no real trade, so every row of these is invented.
CREATE TABLE sample_archive.executions AS SELECT * FROM executions;
CREATE TABLE sample_archive.holdings AS SELECT * FROM holdings;
CREATE TABLE sample_archive.risk_events AS SELECT * FROM risk_events;
CREATE TABLE sample_archive.reports AS SELECT * FROM reports;
CREATE TABLE sample_archive.notifications AS SELECT * FROM notifications
  WHERE risk_event_id IS NOT NULL OR recommendation_id IN (SELECT id FROM sample_archive.recommendations);
CREATE TABLE sample_archive.scopes AS SELECT * FROM scopes;

DELETE FROM notifications WHERE id IN (SELECT id FROM sample_archive.notifications);
DELETE FROM reports;
DELETE FROM risk_events;
DELETE FROM holdings;
-- Trades cannot be deleted. The only exception is here, and the protection is back before the transaction ends.
ALTER TABLE executions DISABLE TRIGGER keep_executions;
DELETE FROM executions;
ALTER TABLE executions ENABLE TRIGGER keep_executions;
DELETE FROM recommendation_sources WHERE recommendation_id IN (SELECT id FROM sample_archive.recommendations);
-- A real recommendation that replaced or came from an invented one stops this, and nothing changes.
DELETE FROM recommendations WHERE is_synthetic;

-- The stored statuses came from the invented trades. With no holdings there is no drawdown.
UPDATE scopes SET status = 'active' WHERE status <> 'active';

COMMIT;
