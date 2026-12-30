/*
 * FinAI – מסך 08 דוחות: תמונת המצב של סיום הניסוי מה-backend.
 * אם הטעינה נכשלת לא מוצגים מספרים. ערך חסר מוצג כ"לא ניתן להערכה", ולא כ-0.
 */
(function () {
  'use strict';

  var NA = 'לא ניתן להערכה';
  var SCOPE = { total: 'תיק כולל', short: 'טווח קצר', medium: 'טווח בינוני' };
  var STATUS = { active: 'פעיל', review: 'בדיקה מחייבת (5%)', paused: 'כניסות מושהות (10%)', unknown: NA };
  var REASON = { missing_price: 'חסר מחיר', stale_price: 'מחיר לא עדכני', missing_rate: 'חסר שער דולר', stale_rate: 'שער דולר לא עדכני' };
  var REFUSED = {
    not_operator: 'רק מפעיל יכול לשמור תמונת מצב.',
    already_final: 'כבר נשמרה תמונת מצב סופית.',
    experiment_not_over: 'הניסוי עדיין לא הסתיים.',
    too_many_snapshots: 'נשמרו כבר 20 גרסאות, ואי אפשר להוסיף.'
  };
  var ANSWERED_NONE = 'אין המלצה שנענתה';
  var FAILURE = {
    timeout: 'ההרצה ארכה יותר מדי', openai_refused: 'ספק המודל סירב', interrupted: 'ההרצה נקטעה', internal: 'שגיאה פנימית'
  };
  var NUMBERS = ['live-capital', 'live-value', 'live-pnl', 'live-costs', 'live-realized'];
  var TABLES = ['live-units', 'live-holdings', 'live-executions', 'live-risks', 'detail-executions', 'detail-drawdown', 'detail-risks'];
  var DETAIL_TABLES = ['detail-metrics', 'detail-recommendations', 'detail-failures'];

  function $(id) { return document.getElementById(id); }
  function setText(id, text) { $(id).textContent = text; }

  function row(D, cells) {
    return '<tr>' + cells.map(function (c) { return '<td class="py-space-sm px-space-sm">' + D.esc(c) + '</td>'; }).join('') + '</tr>';
  }

  function fill(D, id, rows, columns, empty) {
    $(id).innerHTML = rows.length ? rows.map(function (cells) { return row(D, cells); }).join('')
      : '<tr><td class="py-space-sm px-space-sm" colspan="' + columns + '">' + D.esc(empty) + '</td></tr>';
  }

  function renderDetails(D, d) {
    var s = d.summary, f = D.fmt;
    var goal = function (name) { return [name, NA, 'אין עדיין מספיק מדידות (docs/experiment-results.md)']; };
    fill(D, 'detail-metrics', [
      ['המלצות שנוצרו', String(s.recommendations), 'מתוכן ״להמליץ״: ' + s.recommended],
      ['אושרו / נדחו / לא נענו בזמן', s.approved + ' / ' + s.rejected + ' / ' + s.expired, 'רק המלצות ״להמליץ״ דורשות תשובה. הוחלפו בהמלצה חדשה לפני סוף חלון התגובה: ' + s.replaced],
      ['זמן תגובה חציוני', s.medianResponseMinutes == null ? NA : s.medianResponseMinutes + ' דקות', s.answered ? 'לפי ' + s.answered + ' תשובות' : ANSWERED_NONE],
      goal('הבנת ההמלצה'), goal('חיסכון בזמן'), goal('קלות שימוש')
    ], 3, 'אין נתונים');
    fill(D, 'detail-recommendations', d.recommendations.map(function (r) {
      var quantity = r.proposedQuantity == null ? '—' : r.proposedQuantity + ' / ' + (r.boughtQuantity == null ? 'לא נקנתה' : r.boughtQuantity);
      var reason = r.answer !== 'נדחה' ? '—' : [r.rejectionReason || 'לא צוינה', r.rejectionNote].filter(Boolean).join(': ');
      return [f.dateTime(r.createdAt), r.ticker, SCOPE[r.scope], r.decision, r.answer || '—', reason,
        r.responseMinutes == null ? '—' : r.responseMinutes + ' דקות', quantity];
    }), 8, 'לא נוצרו המלצות בתקופת הניסוי');
    fill(D, 'detail-failures', d.failures.map(function (x) {
      return [f.dateTime(x.startedAt), FAILURE[x.error] || x.error || 'תקלה לא ידועה', 'לא נוצרה המלצה בהרצה הזו', 'להריץ שוב, ואם זה חוזר לבדוק את יומן השרת'];
    }), 4, 'לא נרשמו הרצות שנכשלו');
    setText('detail-status', 'סיבה לאי-ביצוע שאינה ידועה לא מנוחשת.');
  }

  function failDetails() {
    DETAIL_TABLES.forEach(function (id) { $(id).innerHTML = ''; });
    setText('detail-status', 'לא ניתן לטעון את הדוח המפורט. לא מוצגים בו המלצות ותקלות. נסו לרענן את הדף.');
  }

  function render(D, d) {
    var f = D.fmt, esc = D.esc;
    var money = function (n) { return n == null ? NA : f.ils2(n); };
    var signed = function (n) { return n == null ? NA : (n > 0 ? '+' : '') + f.ils2(n); };
    var result = function (n, pct) { return n == null ? NA : signed(n) + ' (' + f.pct(pct) + ')'; };
    var price = function (n, currency) { return currency === 'USD' ? f.usd2(n) : f.ils2(n); };
    var saved = d.state === 'saved';
    var badge = saved ? (d.final ? 'תמונת מצב סופית' : 'נשמרה, לא סופית')
      : d.state === 'preview' ? 'תצוגה מקדימה – לא נשמרה' : 'תצוגה מקדימה – הניסוי טרם הסתיים';
    var status = saved ? 'גרסה ' + d.version + ', נשמרה ב-' + f.dateTime(d.takenAt) + '. הנתונים נכונים לנקודת החיתוך.'
      : d.state === 'preview' ? 'הנתונים נכונים לנקודת החיתוך, ' + f.dateTime(d.cutoff) + '. תמונת המצב עדיין לא נשמרה.'
      : 'תמונת המצב תופק בסיום הניסוי, ' + f.dateTime(d.cutoff) + '. כאן מוצגים הנתונים נכון ל-' + f.dateTime(d.asOf) + ', והם לא סופיים.';
    setText('live-badge', badge);
    setText('live-status', status);
    $('live-incomplete').innerHTML = d.incomplete.map(function (i) { return '<li>' + esc(i.ticker + ': ' + REASON[i.reason]) + '</li>'; }).join('');

    var total = d.units.filter(function (u) { return u.scope === 'total'; })[0];
    var stale = d.holdings.some(function (h) { return h.value != null && !h.current; }) ? ' (לא עדכני)' : '';
    setText('live-capital', money(total.capital));
    setText('live-value', total.value == null ? NA : money(total.value) + stale);
    setText('live-pnl', result(total.pnl, total.pnlPct));
    setText('live-costs', money(total.fees + total.fxCosts));
    setText('live-realized', signed(total.realized) + ' / ' + signed(total.unrealized));
    setText('live-profit', saved && d.final ? (total.pnl > 0 ? 'עומד ביעד' : 'לא עומד ביעד') + ': ' + result(total.pnl, total.pnlPct) : NA);

    fill(D, 'live-units', d.units.map(function (u) {
      return [SCOPE[u.scope], money(u.capital), money(u.cash), money(u.positionsValue), money(u.value), result(u.pnl, u.pnlPct),
        signed(u.realized), signed(u.unrealized), money(u.fees + u.fxCosts), STATUS[u.status]];
    }), 10, 'אין נתונים');
    fill(D, 'live-holdings', d.holdings.map(function (h) {
      return [h.ticker + ' – ' + h.name + ' (' + h.exchange + ')', SCOPE[h.scope], h.quantity, money(h.cost),
        h.price == null ? 'חסר' : price(h.price, h.currency) + ' · ' + f.dateTime(h.priceAsOf) + ' · ' + h.priceSource,
        h.currency === 'ILS' ? '—' : h.rate == null ? 'חסר' : h.rate.toFixed(4) + ' · ' + f.dateTime(h.rateAsOf) + ' · ' + h.rateSource,
        h.value == null ? NA : money(h.value) + (h.current ? '' : ' (לא עדכני)'), result(h.pnl, h.pnlPct)];
    }), 8, 'אין החזקות פתוחות');
    var trades = d.executions.map(function (e) {
      return [f.dateTime(e.executed_at), e.ticker, SCOPE[e.scope], e.side === 'buy' ? 'קנייה' : 'מכירה', e.quantity,
        price(e.price, e.currency), e.currency === 'ILS' ? '—' : Number(e.fx_rate).toFixed(4),
        money(e.amount_ils), money(e.fee_ils), money(e.fx_cost_ils)];
    });
    var risks = d.riskEvents.map(function (r) {
      return [f.dateTime(r.triggered_at), SCOPE[r.scope], r.level + '%', money(r.drawdown_ils), r.action, r.resolution_note || 'אין'];
    });
    // Nothing writes risk events yet, so an empty list does not prove that no threshold was crossed.
    var noRisks = 'לא נרשמו אירועים. המערכת עדיין לא רושמת אותם אוטומטית, ולכן זה לא מוכיח שלא נחצה סף.';
    fill(D, 'live-executions', trades, 10, 'לא נרשמו עסקאות');
    fill(D, 'detail-executions', trades, 10, 'לא נרשמו עסקאות');
    fill(D, 'live-risks', risks, 6, noRisks);
    fill(D, 'detail-risks', risks, 6, noRisks);
    // Without trades the value never left the initial capital. With trades there is no full price history to measure.
    fill(D, 'detail-drawdown', d.units.map(function (u) {
      return [SCOPE[u.scope], d.executions.length ? NA + ' (אין רצף מחירים מלא)' : money(0), money(u.drawdown)];
    }), 3, 'אין נתונים');

    var button = $('snapshot-save');
    button.classList.toggle('hidden', !d.canSave);
    button.textContent = saved ? 'שמירת גרסה חדשה' : 'שמירת תמונת מצב';
    button.disabled = false;
    $('main-content').setAttribute('data-loaded', 'true');
  }

  function fail() {
    $('main-content').removeAttribute('data-loaded');
    NUMBERS.forEach(function (id) { setText(id, '—'); });
    TABLES.forEach(function (id) { $(id).innerHTML = ''; });
    $('live-incomplete').innerHTML = '';
    $('snapshot-save').classList.add('hidden');
    setText('live-profit', NA);
    setText('live-badge', 'לא נטען');
    setText('live-status', 'לא ניתן לטעון את הדוח. לא מוצגים מספרים. נסו לרענן את הדף.');
  }

  function load() {
    var D = window.FinAIData;
    var short = D.get('snapshot').then(function (d) { render(D, d); }).catch(function (err) {
      console.error(err);
      fail();
    });
    var detailed = D.get('report/details').then(function (d) { renderDetails(D, d); }).catch(function (err) {
      console.error(err);
      failDetails();
    });
    return Promise.all([short, detailed]);
  }

  function save() {
    var button = $('snapshot-save');
    button.disabled = true;
    return window.FinAIData.post('snapshot', {}).then(load, function (err) {
      button.disabled = false;
      setText('live-status', 'השמירה נכשלה. ' + (REFUSED[err.code] || 'נסו שוב.'));
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    $('snapshot-save').addEventListener('click', save);
    load();
  });
})();
