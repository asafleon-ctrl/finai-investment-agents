import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isCurrentClose, isCurrentRate, lastUsSession, usClose } from '../src/freshness.js';

const at = (iso) => Date.parse(iso);

test('the US close is 16:00 in New York, in winter and in summer', () => {
  assert.equal(usClose('2026-12-28'), '2026-12-28T21:00:00.000Z');
  assert.equal(usClose('2026-07-06'), '2026-07-06T20:00:00.000Z');
});

test('the last session skips today until it closes, weekends and holidays', () => {
  assert.equal(lastUsSession(at('2026-12-29T20:59:00Z')), '2026-12-28');
  assert.equal(lastUsSession(at('2026-12-29T21:00:00Z')), '2026-12-29');
  assert.equal(lastUsSession(at('2026-12-28T15:00:00Z')), '2026-12-24'); // Christmas and a weekend
  assert.equal(lastUsSession(at('2027-01-01T23:00:00Z')), '2026-12-31');
  assert.equal(lastUsSession(at('2028-03-01T12:00:00Z')), null); // a year that is not listed
});

test('a close is current only for the last session, and never where it cannot be verified', () => {
  const now = at('2026-12-29T14:30:00Z');
  assert.equal(isCurrentClose(usClose('2026-12-28'), 'US', now), true);
  assert.equal(isCurrentClose(usClose('2026-12-24'), 'US', now), false);
  assert.equal(isCurrentClose(usClose('2026-12-28'), 'IL', now), false);
});

test('a rate is current until the next publication, or when the bank still gave it afterwards', () => {
  const monday = { as_of: '2026-12-28T13:20:00Z', fetched_at: '2026-12-28T13:30:00Z' }; // 15:20 in Israel
  assert.equal(isCurrentRate(monday, at('2026-12-29T12:00:00Z')), true); // Tuesday 14:00
  assert.equal(isCurrentRate(monday, at('2026-12-29T13:30:00Z')), false); // Tuesday 15:30
  assert.equal(isCurrentRate({ ...monday, fetched_at: '2026-12-29T15:00:00Z' }, at('2026-12-29T16:00:00Z')), true); // no new rate that day
  const friday = { as_of: '2027-01-01T10:00:00Z', fetched_at: '2027-01-01T15:00:00Z' };
  assert.equal(isCurrentRate(friday, at('2027-01-04T10:00:00Z')), true); // over the weekend
  assert.equal(isCurrentRate(friday, at('2027-01-04T14:00:00Z')), false);
});
