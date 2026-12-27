-- The details every recommendation must have (docs/spec.md, "מבנה המלצה מחייב").
BEGIN;

ALTER TABLE recommendations
  ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  -- The earlier version this one replaces. A replaced recommendation can no longer be executed.
  ADD COLUMN replaces_id integer UNIQUE REFERENCES recommendations (id),
  ADD COLUMN action text CHECK (action IN ('buy', 'hold', 'reduce', 'sell')),
  ADD COLUMN proposed_amount_ils numeric(12,2) CHECK (proposed_amount_ils > 0),
  ADD COLUMN main_risk text,
  ADD COLUMN holding_period text,
  ADD COLUMN change_conditions text,
  ADD COLUMN uncertainty text,
  ADD COLUMN rejection_reason text CHECK (rejection_reason IN ('סיכון גבוה', 'צורך בנזילות', 'טווח לא מתאים', 'סיבה אחרת')),
  ADD COLUMN rejection_note text,
  ADD COLUMN is_synthetic boolean NOT NULL DEFAULT false;

CREATE TABLE recommendation_sources (
  id serial PRIMARY KEY,
  recommendation_id integer NOT NULL REFERENCES recommendations (id),
  title text NOT NULL,
  publisher text NOT NULL,
  url text CHECK (url ~ '^https://'),
  -- A claim, such as a social media post, stays a claim until it is verified.
  kind text NOT NULL CHECK (kind IN ('עובדה', 'טענה')),
  published_at timestamptz NOT NULL,
  collected_at timestamptz NOT NULL,
  is_synthetic boolean NOT NULL DEFAULT false,
  CHECK (collected_at >= published_at)
);
CREATE INDEX ON recommendation_sources (recommendation_id);
ALTER TABLE recommendation_sources ENABLE ROW LEVEL SECURITY;
CREATE POLICY demo_read_only ON recommendation_sources FOR SELECT TO authenticated USING (true);
GRANT SELECT ON recommendation_sources TO authenticated;

-- The recommendations so far are invented demo data, so their new details are too, and are marked as such.
UPDATE recommendations SET is_synthetic = true;
UPDATE recommendations r SET
  action = 'buy',
  proposed_amount_ils = round(r.proposed_quantity * r.reference_price * CASE s.currency WHEN 'ILS' THEN 1 ELSE
    (SELECT f.rate FROM fx_rates f WHERE f.pair = 'USD/ILS' AND f.as_of <= r.created_at ORDER BY f.as_of DESC LIMIT 1) END, 2),
  main_risk = CASE r.scope WHEN 'short' THEN 'תנודתיות גבוהה בטווח של ימים (נתון לדוגמה)'
    ELSE 'שינוי בתחזית החברה לפני סיום הניסוי (נתון לדוגמה)' END,
  holding_period = CASE r.scope WHEN 'short' THEN 'כמה ימים' ELSE 'עד סיום הניסוי לכל היותר' END,
  change_conditions = 'שינוי מהותי במחיר, או מידע חדש שסותר את הנימוק (נתון לדוגמה)',
  uncertainty = 'המחירים והאירועים מומצאים, ולכן אין לראות בהמלצה מידע על המניה'
FROM stocks s
WHERE s.id = r.stock_id AND r.agent_d_decision = 'להמליץ';
INSERT INTO recommendation_sources (recommendation_id, title, publisher, kind, published_at, collected_at, is_synthetic)
SELECT id, agent_b_fact, 'מקור לדוגמה (סינתטי)', 'עובדה', created_at - interval '2 hours', created_at - interval '1 hour', true
FROM recommendations WHERE agent_d_decision = 'להמליץ' AND agent_b_fact IS NOT NULL;

ALTER TABLE recommendations
  ADD CONSTRAINT recommendations_complete CHECK (agent_d_decision <> 'להמליץ' OR (
    action IS NOT NULL AND main_risk IS NOT NULL AND holding_period IS NOT NULL AND change_conditions IS NOT NULL
    AND (action = 'hold' OR (proposed_quantity > 0 AND proposed_quantity IS NOT NULL
      AND proposed_amount_ils IS NOT NULL AND reference_price IS NOT NULL)))),
  ADD CONSTRAINT recommendations_approved_in_time CHECK (user_status <> 'אושר' OR (
    user_decided_at IS NOT NULL AND user_decided_at >= created_at AND user_decided_at <= response_window_ends)),
  ADD CONSTRAINT recommendations_rejection_feedback CHECK (
    user_status = 'נדחה' OR (rejection_reason IS NULL AND rejection_note IS NULL)),
  ADD CONSTRAINT recommendations_version_link CHECK ((version = 1) = (replaces_id IS NULL));

COMMIT;
