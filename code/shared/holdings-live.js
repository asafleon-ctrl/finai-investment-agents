/*
 * FinAI – מסך 05 החזקות: טעינת נתונים חיים מ-Neon Data API.
 * אם הטעינה נכשלת, התוכן הסטטי של המסך נשאר ומוצגת הודעה.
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

    return Promise.all([
      D.query('holdings', { select: 'id,scope,quantity,avg_cost,cost_ils,opened_at,stock_id,stocks(ticker,name,exchange,currency)', order: 'scope.asc,opened_at.asc' }),
      D.query('fx_rates', { select: 'rate,as_of', pair: 'eq.USD/ILS', order: 'as_of.desc', limit: '1' }),
      D.query('scopes', { select: 'scope,initial_capital,review_threshold,pause_threshold,status' }),
      D.query('portfolios', { select: 'initial_capital', limit: '1' }),
      D.query('diversification_policies', { select: 'status,policy,proposed_at', order: 'proposed_at.desc', limit: '1' })
    ]).then(function (res) {
      var holdings = res[0], fx = res[1][0], scopes = res[2], portfolio = res[3][0], policy = res[4][0];
      var ids = holdings.map(function (h) { return h.stock_id; }).join(',');
      if (!ids) return render(D, holdings, {}, {}, fx, scopes, portfolio, policy);
      return Promise.all([
        D.query('prices', { select: 'stock_id,price,as_of', stock_id: 'in.(' + ids + ')', order: 'as_of.desc', limit: String(holdings.length * 3) }),
        D.query('recommendations', { select: 'stock_id,scope,agent_d_decision,rationale,created_at', stock_id: 'in.(' + ids + ')', order: 'created_at.desc' })
      ]).then(function (r2) {
        var prices = latestBy(r2[0], 'stock_id');
        var recs = {};
        r2[1].forEach(function (r) { var k = r.stock_id + ':' + r.scope; if (!recs[k]) recs[k] = r; });
        render(D, holdings, prices, recs, fx, scopes, portfolio, policy);
      });
    });
  }

  function render(D, holdings, prices, recs, fx, scopes, portfolio, policy) {
    var f = D.fmt, esc = D.esc;
    var rate = fx ? Number(fx.rate) : null;
    var scopeMap = {};
    scopes.forEach(function (s) { scopeMap[s.scope] = s; });

    var rows = holdings.map(function (h) {
      var st = h.stocks, p = prices[h.stock_id];
      var isUsd = st.currency === 'USD';
      var price = p ? Number(p.price) : null;
      var value = price == null ? null : h.quantity * price * (isUsd ? rate : 1);
      var cost = Number(h.cost_ils);
      return { h: h, st: st, p: p, isUsd: isUsd, value: value, cost: cost, pnl: value == null ? null : value - cost };
    });

    var totalCost = rows.reduce(function (a, r) { return a + r.cost; }, 0);
    var equity = rows.reduce(function (a, r) { return a + (r.value || 0); }, 0);
    var pnl = equity - totalCost;
    var capital = Number(portfolio ? portfolio.initial_capital : 30000);
    var cash = capital - totalCost;
    var lastPriceAt = rows.reduce(function (a, r) { return r.p && (!a || r.p.as_of > a) ? r.p.as_of : a; }, null);

    // --- פס עליון ---
    if (rate) {
      setText('live-fx', '₪' + rate.toFixed(4));
      var fxEl = $('live-fx'); if (fxEl) fxEl.title = 'עודכן: ' + f.dateTime(fx.as_of);
    }
    setText('live-cash', f.ils(cash));
    setText('live-cash-usd', rate ? '(' + f.usd2(cash / rate) + ')' : '');
    setText('live-total', f.ils(cash + equity));

    // --- כותרת ושבבי סיכום ---
    setText('live-badge', 'נתונים סינתטיים · Neon');
    setText('live-status', 'נתונים חיים מ-Neon Data API · כסף מדומה · מחירים סינתטיים (לא נתוני שוק)');
    setText('live-nav-count', String(rows.length));
    setText('live-positions', rows.length + ' פוזיציות פעילות');
    setText('live-equity', f.ils(equity));
    setText('live-pnl', f.signedIls(pnl));
    setText('live-pnl-pct', '(' + f.pct(totalCost ? pnl / totalCost : 0) + ')');
    setText('live-updated', lastPriceAt ? f.dateTime(lastPriceAt) : 'אין נתונים');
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
      var base = cash + equity;
      conc.innerHTML = rows.map(function (r) {
        var share = base ? (r.value || 0) / base : 0;
        return '<div class="bg-surface-container-low p-3 rounded-lg border border-outline-variant/60 flex flex-col gap-2">' +
          '<div class="flex justify-between items-center text-label-md font-label-md">' +
          '<span class="font-semibold text-on-surface">' + esc(r.st.name) + ' ' + esc(r.st.ticker) + '</span>' +
          '<span class="font-mono font-bold text-on-surface tabular-nums">' + f.pct(share).replace('+', '') + '</span></div>' +
          '<div class="w-full bg-surface-container h-2 rounded-full overflow-hidden" role="img" aria-label="משקל בתיק ' + f.pct(share).replace('+', '') + '">' +
          '<div class="bg-primary h-full rounded-full" style="width:' + (share * 100).toFixed(1) + '%"></div></div>' +
          '<div class="flex justify-between text-[11px] text-on-surface-variant">' +
          '<span>משקל בפועל מתוך התיק</span><span class="tabular-nums">שווי: ' + (r.value == null ? '—' : f.ils(r.value)) + '</span></div></div>';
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
        var cur = r.p ? (r.isUsd ? f.usd2(Number(r.p.price)) : f.ils2(Number(r.p.price))) : '—';
        return '<tr class="hover:bg-surface-container-high/40 transition-colors" data-scope="' + esc(h.scope) + '">' +
          '<td class="py-space-md px-space-md"><div class="flex items-center gap-space-sm">' +
          '<div class="min-w-8 h-8 px-1 rounded-lg bg-surface-container-highest flex items-center justify-center font-bold text-primary border border-outline-variant text-label-sm">' + esc(st.ticker) + '</div>' +
          '<div><div class="font-semibold text-on-surface">' + esc(st.name) + '</div>' +
          '<div class="text-body-sm font-body-sm text-on-surface-variant">' + esc(st.exchange) + ' · נפתח ' + f.date(h.opened_at) + '</div></div></div></td>' +
          '<td class="py-space-md px-space-md"><span class="px-2 py-0.5 rounded bg-surface-container-high text-on-surface text-label-sm font-label-sm">' + SCOPE_LABEL[h.scope] + '</span></td>' +
          '<td class="py-space-md px-space-md font-mono text-label-md">' + (r.isUsd ? 'USD ($)' : 'ILS (₪)') + '</td>' +
          '<td class="py-space-md px-space-md font-mono text-center tabular-nums">' + h.quantity.toLocaleString('he-IL') + ' יח׳</td>' +
          '<td class="py-space-md px-space-md font-mono tabular-nums">' + avg + '</td>' +
          '<td class="py-space-md px-space-md font-mono tabular-nums"><div class="font-bold">' + (r.value == null ? '—' : f.ils(r.value)) + '</div>' +
          '<div class="text-[11px] text-on-surface-variant">' + cur + (r.p ? ' · ' + f.dateTime(r.p.as_of) : '') + '</div></td>' +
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

    // מגירת התחקיר הסטטית מתארת פוזיציה שאינה בנתונים – מוסתרת כשיש נתונים חיים
    var drawer = $('live-static-drawer');
    // classList ולא hidden: מחלקת flex של Tailwind גוברת על המאפיין hidden
    if (drawer) drawer.classList.add('hidden');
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

  function refresh() {
    setText('live-status', 'טוען נתונים מ-Neon…');
    return load().catch(function (err) {
      console.error('[FinAI] live data failed:', err);
      setText('live-status', 'לא ניתן לטעון נתונים חיים – מוצגים נתוני דוגמה סטטיים');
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
