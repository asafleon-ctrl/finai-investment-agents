/*
 * FinAI – מסך 05 החזקות: טעינת נתונים חיים מה-backend.
 * אם הטעינה נכשלת לא מוצגים מספרים, ומוצגת הודעה.
 * מחיר חסר מוצג כחסר, ומחיר לא עדכני מוצג עם הסתייגות.
 */
(function () {
  'use strict';

  var SCOPE_LABEL = { short: 'טווח קצר', medium: 'טווח בינוני' };
  // צבעים לפי DESIGN.md: אמרלד = תקין, ענבר = בדיקת 5%, ארגמן = הקפאת 10% בלבד
  var SCOPE_STATUS = {
    active: { text: 'פעיל', cls: 'bg-primary/10 text-primary border-primary/30', dot: 'bg-primary' },
    review: { text: 'בדיקה מחייבת (5%)', cls: 'bg-tertiary/10 text-tertiary border-tertiary/40', dot: 'bg-tertiary' },
    paused: { text: 'כניסות מושהות (10%)', cls: 'bg-error/10 text-error border-error/40', dot: 'bg-error' }
  };

  function $(id) { return document.getElementById(id); }
  function setText(id, text) { var el = $(id); if (el) el.textContent = text; }

  function latestBy(rows, key) {
    var out = {};
    rows.forEach(function (r) { if (!(r[key] in out)) out[r[key]] = r; });
    return out;
  }

  function load() {
    var D = window.FinAIData;
    if (!D) return Promise.reject(new Error('finai-data.js missing'));

    return D.get('holdings').then(function (d) {
      var prices = latestBy(d.prices, 'stock_id');
      var recs = {};
      d.recommendations.forEach(function (r) { var k = r.stock_id + ':' + r.scope; if (!recs[k]) recs[k] = r; });
      render(D, d.holdings, prices, recs, d.fx, d.scopes, d.portfolio, d.policy, d.costsPaid);
    });
  }

  function render(D, holdings, prices, recs, fx, scopes, portfolio, policy, costsPaid) {
    var f = D.fmt, esc = D.esc;
    var rate = fx ? Number(fx.rate) : null;
    var NA = 'לא ניתן להערכה';
    var scopeMap = {};
    scopes.forEach(function (s) { scopeMap[s.scope] = s; });

    var rows = holdings.map(function (h) {
      var st = h.stocks, p = prices[h.stock_id];
      var isUsd = st.currency === 'USD';
      var price = p ? Number(p.price) : null;
      // החזקה שנמכרה כולה שווה 0, ואין צורך במחיר בשבילה.
      var value = Number(h.quantity) === 0 ? 0 : price == null || (isUsd && rate == null) ? null : h.quantity * price * (isUsd ? rate : 1);
      var stale = value != null && Number(h.quantity) > 0 && (!p.current || (isUsd && !fx.current));
      var cost = Number(h.cost_ils);
      return { h: h, st: st, p: p, isUsd: isUsd, value: value, stale: stale, cost: cost, pnl: value == null ? null : value - cost };
    });

    var totalCost = rows.reduce(function (a, r) { return a + r.cost; }, 0);
    // מחיר חסר אחד הופך את הסכום ללא ידוע: פער לעולם לא נספר כ-0.
    var missing = rows.filter(function (r) { return r.value == null; }).map(function (r) { return r.st.ticker; });
    var stale = rows.some(function (r) { return r.stale; });
    var equity = missing.length ? null : rows.reduce(function (a, r) { return a + r.value; }, 0);
    var pnl = equity == null ? null : equity - totalCost;
    var capital = Number(portfolio ? portfolio.initial_capital : 30000);
    var cash = capital - totalCost - costsPaid;
    var total = equity == null ? null : cash + equity;
    // הישן ביותר: הסכום עדכני רק כמו החלק הכי ישן שלו.
    var oldestPrice = rows.reduce(function (a, r) { return r.p && (!a || r.p.as_of < a.as_of) ? r.p : a; }, null);

    // --- פס עליון ---
    setText('live-fx', rate ? '₪' + rate.toFixed(4) + (fx.current ? '' : ' (לא עדכני)') : 'חסר');
    var fxEl = $('live-fx'); if (fxEl) fxEl.title = rate ? fx.source + ' · ' + f.dateTime(fx.as_of) : 'אין שער ממקור אמיתי';
    setText('live-cash', f.ils(cash));
    setText('live-cash-usd', rate ? '(' + f.usd2(cash / rate) + ')' : '');
    setText('live-total', total == null ? NA : f.ils(total) + (stale ? ' (לא עדכני)' : ''));

    // --- כותרת ושבבי סיכום ---
    setText('live-badge', 'מחירי סגירה · Neon');
    setText('live-status', 'נתונים חיים מ-Neon · כסף מדומה' + (missing.length ? ' · חסר מחיר או שער: ' + missing.join(', ') : '') + (stale ? ' · חלק מהנתונים אינם עדכניים' : ''));
    setText('live-nav-count', String(rows.length));
    setText('live-positions', rows.length + ' פוזיציות פעילות');
    setText('live-equity', equity == null ? NA : f.ils(equity));
    setText('live-pnl', pnl == null ? NA : f.signedIls(pnl));
    setText('live-pnl-pct', pnl == null ? '' : '(' + f.pct(totalCost ? pnl / totalCost : 0) + ')');
    setText('live-updated', oldestPrice ? f.dateTime(oldestPrice.as_of) + ' · ' + oldestPrice.source : 'אין מחירים');
    var neg = pnl < 0;
    var chip = $('live-pnl-chip');
    if (chip) {
      chip.className = 'flex items-center gap-1.5 px-3 py-1 rounded-lg border ' + (neg ? 'bg-error/10 border-error/40' : 'bg-primary/10 border-primary/40');
      ['live-pnl', 'live-pnl-pct', 'live-pnl-icon'].forEach(function (id) {
        var el = $(id); if (el) el.classList.replace(neg ? 'text-primary' : 'text-error', neg ? 'text-error' : 'text-primary');
      });
      setText('live-pnl-icon', neg ? 'trending_down' : 'trending_up');
    }

    ['all', 'short', 'medium'].forEach(function (k) {
      var n = k === 'all' ? rows.length : rows.filter(function (r) { return r.h.scope === k; }).length;
      document.querySelectorAll('[data-count="' + k + '"]').forEach(function (el) { el.textContent = n; });
    });

    // --- פיזור: משקל בפועל בלבד; אין מגבלות עד שהמשתמש מאשר את הצעת סוכן ג׳ ---
    var pol = $('live-policy');
    if (pol) {
      var approved = policy && policy.status === 'אושר';
      pol.innerHTML = '<span class="flex items-center gap-1 ' + (approved ? 'text-primary' : 'text-tertiary') + '">' +
        '<span class="w-2 h-2 rounded-full ' + (approved ? 'bg-primary' : 'bg-tertiary') + '"></span>' +
        'מדיניות פיזור (סוכן ג׳): ' + esc(policy ? policy.status : 'טרם הוצעה') + '</span>';
    }
    var conc = $('live-concentration');
    if (conc) {
      conc.innerHTML = rows.map(function (r) {
        var share = total ? r.value / total : 0;
        var shareText = total == null ? NA : f.pct(share).replace('+', '');
        return '<div class="bg-surface-container-low p-3 rounded-lg border border-outline-variant/60 flex flex-col gap-2">' +
          '<div class="flex justify-between items-center text-label-md font-label-md">' +
          '<span class="font-semibold text-on-surface">' + esc(r.st.name) + ' ' + esc(r.st.ticker) + '</span>' +
          '<span class="font-mono font-bold text-on-surface tabular-nums">' + shareText + '</span></div>' +
          '<div class="w-full bg-surface-container h-2 rounded-full overflow-hidden" role="img" aria-label="משקל בתיק ' + shareText + '">' +
          '<div class="bg-primary h-full rounded-full" style="width:' + (share * 100).toFixed(1) + '%"></div></div>' +
          '<div class="flex justify-between text-[11px] text-on-surface-variant">' +
          '<span>משקל בפועל מתוך התיק</span><span class="tabular-nums">שווי: ' + (r.value == null ? 'חסר' : f.ils(r.value)) + '</span></div></div>';
      }).join('');
    }

    // --- טבלת החזקות ---
    var body = $('live-holdings-body');
    if (body) {
      body.innerHTML = rows.map(function (r) {
        var h = r.h, st = r.st, sc = scopeMap[h.scope] || {}, ss = SCOPE_STATUS[sc.status] || SCOPE_STATUS.active;
        var rec = recs[h.stock_id + ':' + h.scope];
        var pnlPct = r.pnl == null ? null : r.pnl / r.cost;
        var pnlCls = r.pnl == null ? 'text-on-surface-variant' : r.pnl < 0 ? 'text-error' : 'text-primary';
        var avg = r.isUsd ? f.usd2(Number(h.avg_cost)) : f.ils2(Number(h.avg_cost));
        var cur = !r.p ? 'אין מחיר ממקור אמיתי'
          : (r.isUsd ? f.usd2(Number(r.p.price)) : f.ils2(Number(r.p.price))) + ' · ' + f.dateTime(r.p.as_of) + ' · ' + esc(r.p.source) + (r.stale ? ' · לא עדכני' : '');
        return '<tr class="hover:bg-surface-container-high/40 transition-colors" data-scope="' + esc(h.scope) + '">' +
          '<td class="py-space-md px-space-md"><div class="flex items-center gap-space-sm">' +
          '<div class="min-w-8 h-8 px-1 rounded-lg bg-surface-container-highest flex items-center justify-center font-bold text-primary border border-outline-variant text-label-sm">' + esc(st.ticker) + '</div>' +
          '<div><div class="font-semibold text-on-surface">' + esc(st.name) + '</div>' +
          '<div class="text-body-sm font-body-sm text-on-surface-variant">' + esc(st.exchange) + ' · נפתח ' + f.date(h.opened_at) + '</div></div></div></td>' +
          '<td class="py-space-md px-space-md"><span class="px-2 py-0.5 rounded bg-surface-container-high text-on-surface text-label-sm font-label-sm">' + SCOPE_LABEL[h.scope] + '</span></td>' +
          '<td class="py-space-md px-space-md font-mono text-label-md">' + (r.isUsd ? 'USD ($)' : 'ILS (₪)') + '</td>' +
          '<td class="py-space-md px-space-md font-mono text-center tabular-nums">' + h.quantity.toLocaleString('he-IL') + ' יח׳</td>' +
          '<td class="py-space-md px-space-md font-mono tabular-nums">' + avg + '</td>' +
          '<td class="py-space-md px-space-md font-mono tabular-nums"><div class="font-bold">' + (r.value == null ? (r.p ? 'שער חסר' : 'מחיר חסר') : f.ils(r.value)) + '</div>' +
          '<div class="text-[11px] text-on-surface-variant">' + cur + '</div></td>' +
          '<td class="py-space-md px-space-md tabular-nums"><div class="' + pnlCls + ' font-bold font-mono">' + (r.pnl == null ? '—' : f.signedIls(r.pnl)) + '</div>' +
          '<div class="' + pnlCls + ' text-[11px] font-mono">' + (pnlPct == null ? '' : f.pct(pnlPct)) + '</div></td>' +
          '<td class="py-space-md px-space-md"><span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-label-sm font-label-sm font-semibold ' + ss.cls + '">' +
          '<span class="w-1.5 h-1.5 rounded-full ' + ss.dot + '"></span>' + ss.text + '</span></td>' +
          '<td class="py-space-md px-space-md">' + (rec
            ? '<div class="font-medium text-on-surface">' + esc(rec.agent_d_decision) + '</div><div class="text-[11px] text-on-surface-variant">' + esc(rec.rationale) + ' · ' + f.dateTime(rec.created_at) + '</div>'
            : '<span class="text-on-surface-variant">אין המלצה</span>') + '</td>' +
          '<td class="py-space-md px-space-md text-center"><a class="inline-block px-3 py-1 rounded bg-surface-container-high hover:bg-surface-variant text-on-surface border border-outline-variant text-label-md font-label-md" href="04-simulated-execution.html">למסך ביצוע מדומה</a></td>' +
          '</tr>';
      }).join('') || '<tr><td colspan="10" class="py-space-lg text-center text-on-surface-variant">אין החזקות פעילות</td></tr>';
    }

    var hint = document.querySelector('#live-holdings-body') && document.querySelector('#live-holdings-body').closest('section').querySelector('.text-label-sm.font-label-sm.text-on-surface-variant');
    if (hint) hint.textContent = 'מחיר נוכחי ושעת עדכון מוצגים מתחת לשווי';
  }

  function wireFilters() {
    var buttons = document.querySelectorAll('[data-filter]');
    var on = 'px-space-md py-1 rounded bg-surface-container-high text-primary font-title text-label-md font-semibold shadow-sm';
    var off = 'px-space-md py-1 rounded text-on-surface-variant hover:text-on-surface hover:bg-surface-container text-label-md font-label-md transition-colors';
    buttons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var k = btn.getAttribute('data-filter');
        buttons.forEach(function (b) {
          var active = b === btn;
          b.className = active ? on : off;
          b.setAttribute('aria-pressed', String(active));
        });
        document.querySelectorAll('#live-holdings-body tr[data-scope]').forEach(function (tr) {
          tr.hidden = k !== 'all' && tr.getAttribute('data-scope') !== k;
        });
      });
    });
  }

  /** בכשל לא נשאר אף מספר מטעינה קודמת. */
  function clear() {
    ['live-fx', 'live-cash', 'live-total', 'live-positions', 'live-equity', 'live-pnl', 'live-updated'].forEach(function (id) { setText(id, '—'); });
    ['live-nav-count', 'live-cash-usd', 'live-pnl-pct', 'live-badge', 'live-policy', 'live-concentration', 'live-holdings-body'].forEach(function (id) { setText(id, ''); });
    document.querySelectorAll('[data-count]').forEach(function (el) { el.textContent = '—'; });
  }

  function refresh() {
    setText('live-status', 'טוען נתונים מ-Neon…');
    return load().catch(function (err) {
      console.error('[FinAI] live data failed:', err);
      clear();
      setText('live-status', 'לא ניתן לטעון את הנתונים כרגע. לא מוצגים מספרים עד שהטעינה תצליח.');
      var el = $('live-status'); if (el) el.classList.add('text-tertiary');
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    wireFilters();
    var refreshBtn = Array.prototype.find.call(document.querySelectorAll('button'), function (b) { return b.textContent.indexOf('רענן נתונים') !== -1; });
    if (refreshBtn) refreshBtn.addEventListener('click', refresh);
    refresh();
  });
})();
