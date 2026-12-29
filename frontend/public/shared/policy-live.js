/*
 * FinAI – מסך 01: מדיניות הפיזור שסוכן ג׳ הציע, והאישור או הדחייה שלה. הנתונים מ-/api/policy.
 * אין במסך מספרים מראש: בלי הצעה שמורה, ובכשל טעינה, לא מוצגים אחוזים.
 */
(function () {
  'use strict';

  var PENDING = 'הצעה – ממתין לאישור';
  var ERRORS = {
    agents_off: 'הסוכנים כבויים כרגע, ולכן אי אפשר לבקש הצעה.',
    not_operator: 'רק משתמש שהורשה יכול לבקש, לאשר או לדחות הצעה.',
    daily_limit: 'כבר נשמרו 5 הצעות ב-24 השעות האחרונות. אפשר לנסות מחר.',
    already_running: 'הסוכן כבר מכין הצעה. אפשר לנסות שוב בעוד רגע.',
    already_decided: 'על ההצעה הזו כבר התקבלה החלטה.',
    policy_replaced: 'יש הצעה חדשה יותר. היא מוצגת עכשיו.',
    bad_policy: 'בהצעה השמורה חסרים ערכים, ולכן אי אפשר לאשר אותה.',
    agent_failed: 'הסוכן לא הצליח להכין הצעה. לא נשמר דבר.'
  };
  var D, f, shown = null, busy = false;

  function $(id) { return document.getElementById(id); }
  function setText(id, text) { $(id).textContent = text; }
  function show(id, on) { $(id).classList[on ? 'remove' : 'add']('hidden'); }

  /** הצעה ישנה או חלקית לא מוצגת כאילו יש בה מספרים. */
  function complete(p) {
    return Boolean(p) && ['max_stock_pct', 'max_sector_pct', 'min_holdings', 'max_holdings'].every(function (k) { return typeof p[k] === 'number'; });
  }

  function statusLine(row) {
    if (!row) return 'אין עדיין הצעה של סוכן ג׳. קניות חסומות.';
    if (row.status === PENDING) return 'הצעה מ-' + f.dateTime(row.proposed_at) + ' – ממתין לאישורך. קניות חסומות.';
    var decided = row.decided_at ? ' ב-' + f.dateTime(row.decided_at) : '';
    return row.status === 'אושר' ? 'המדיניות אושרה' + decided + '.' : 'ההצעה נדחתה' + decided + '. קניות חסומות.';
  }

  function render(data) {
    var row = data.latest, policy = row && complete(row.policy) ? row.policy : null;
    var pending = Boolean(row) && row.status === PENDING;
    shown = row;
    setText('policy-status', statusLine(row) + (row && !policy ? ' בהצעה השמורה אין ערכים להצגה.' : ''));
    setText('policy-stock', policy ? policy.max_stock_pct + '%' : '—');
    setText('policy-sector', policy ? policy.max_sector_pct + '%' : '—');
    setText('policy-holdings', policy ? policy.min_holdings + '–' + policy.max_holdings : '—');
    setText('policy-rationale', policy && policy.rationale ? 'הנימוק של סוכן ג׳: ' + policy.rationale : '');
    setText('policy-used-preference', policy && policy.preference ? 'ההעדפה שתורגמה: ״' + policy.preference + '״' : '');
    setText('policy-step', !row ? 'אין עדיין הצעה' : pending ? 'ממתין לאישור' : row.status === 'אושר' ? 'אושרה' : 'נדחתה');
    show('policy-request', data.operator && data.enabled);
    show('policy-approve', data.operator && pending && Boolean(policy));
    show('policy-reject', data.operator && pending);
    if (!data.operator) setText('policy-result', ERRORS.not_operator);
  }

  function load() {
    return D.get('policy').then(render).catch(function (err) {
      console.error('[FinAI] policy failed:', err);
      shown = null;
      ['policy-stock', 'policy-sector', 'policy-holdings'].forEach(function (id) { setText(id, '—'); });
      ['policy-rationale', 'policy-used-preference'].forEach(function (id) { setText(id, ''); });
      ['policy-request', 'policy-approve', 'policy-reject'].forEach(function (id) { show(id, false); });
      setText('policy-step', 'לא ידוע');
      setText('policy-status', 'לא ניתן לטעון את המדיניות כרגע. לא מוצגים מספרים עד שהטעינה תצליח.');
    });
  }

  /** שולח פעולה אחת בכל פעם, ואחריה מציג את מה שנשמר באמת. */
  function act(path, body, waiting, done) {
    if (busy) return Promise.resolve();
    busy = true;
    setText('policy-result', waiting);
    return D.post(path, body).then(function () { return done; }, function (err) {
      return ERRORS[err.code] || 'הפעולה לא הצליחה. אפשר לנסות שוב.';
    }).then(function (message) {
      return load().then(function () { setText('policy-result', message); busy = false; });
    });
  }

  function decide(answer) {
    if (!shown) return;
    if (answer === 'אושר' && !$('policy-ack').checked) {
      setText('policy-result', 'כדי לאשר, יש לסמן קודם שקראת את ההצעה ואת ספי הסיכון.');
      $('policy-ack').focus();
      return;
    }
    act('policy/answer', { id: shown.id, answer: answer }, 'שומר…', answer === 'אושר' ? 'האישור נשמר.' : 'הדחייה נשמרה. קניות חסומות עד לאישור הצעה.');
  }

  document.addEventListener('DOMContentLoaded', function () {
    D = window.FinAIData; f = D.fmt;
    $('policy-propose').addEventListener('click', function () {
      var preference = $('policy-preference').value.trim();
      act('policy/propose', preference ? { preference: preference } : {}, 'סוכן ג׳ מכין הצעה…', 'ההצעה נשמרה וממתינה לאישורך.');
    });
    $('policy-approve').addEventListener('click', function () { decide('אושר'); });
    $('policy-reject').addEventListener('click', function () { decide('נדחה'); });
    load();
  });
})();
