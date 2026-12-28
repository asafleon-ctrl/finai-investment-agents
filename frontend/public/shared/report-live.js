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
  var NUMBERS = ['live-capital', 'live-value', 'live-pnl', 'live-costs', 'live-realized'];
  var TABLES = ['live-units', 'live-holdings', 'live-executions', 'live-risks'];

  function $(id) { return document.getElementById(id); }
  function setText(id, text) { $(id).textContent = text; }

  function render(D, d) {
    var f = D.fmt, esc = D.esc;
    var money = function (n) { return n == null ? NA : f.ils2(n); };
    var signed = function (n) { return n == null ? NA : (n > 0 ? '+' : '') + f.ils2(n); };
    var result = function (n, pct) { return n == null ? NA : signed(n) + ' (' + f.pct(pct) + ')'; };
    var price = function (n, currency) { return currency === 'USD' ? f.usd2(n) : f.ils2(n); };
    var row = function (cells) {
      return '<tr>' + cells.map(function (c) { return '<td class="py-space-sm px-space-sm">' + esc(c) + '</td>'; }).join('') + '</tr>';
    };
    var fill = function (id, rows, columns, empty) {
      $(id).innerHTML = rows.length ? rows.map(row).join('')
        : '<tr><td class="py-space-sm px-space-sm" colspan="' + columns + '">' + esc(empty) + '</td></tr>';
    };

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

    fill('live-units', d.units.map(function (u) {
      return [SCOPE[u.scope], money(u.capital), money(u.cash), money(u.positionsValue), money(u.value), result(u.pnl, u.pnlPct),
        signed(u.realized), signed(u.unrealized), money(u.fees + u.fxCosts), STATUS[u.status]];
    }), 10, 'אין נתונים');
    fill('live-holdings', d.holdings.map(function (h) {
      return [h.ticker + ' – ' + h.name + ' (' + h.exchange + ')', SCOPE[h.scope], h.quantity, money(h.cost),
        h.price == null ? 'חסר' : price(h.price, h.currency) + ' · ' + f.dateTime(h.priceAsOf) + ' · ' + h.priceSource,
        h.currency === 'ILS' ? '—' : h.rate == null ? 'חסר' : h.rate.toFixed(4) + ' · ' + f.dateTime(h.rateAsOf) + ' · ' + h.rateSource,
        h.value == null ? NA : money(h.value) + (h.current ? '' : ' (לא עדכני)'), result(h.pnl, h.pnlPct)];
    }), 8, 'אין החזקות פתוחות');
    fill('live-executions', d.executions.map(function (e) {
      return [f.dateTime(e.executed_at), e.ticker, SCOPE[e.scope], e.side === 'buy' ? 'קנייה' : 'מכירה', e.quantity,
        price(e.price, e.currency), e.currency === 'ILS' ? '—' : Number(e.fx_rate).toFixed(4),
        money(e.amount_ils), money(e.fee_ils), money(e.fx_cost_ils)];
    }), 10, 'לא נרשמו עסקאות');
    fill('live-risks', d.riskEvents.map(function (r) {
      return [f.dateTime(r.triggered_at), SCOPE[r.scope], r.level + '%', money(r.drawdown_ils), r.action, r.resolution_note || 'אין'];
    }), 6, 'לא נרשמו אירועים');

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
    return D.get('snapshot').then(function (d) { render(D, d); }).catch(function (err) {
      console.error(err);
      fail();
    });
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
