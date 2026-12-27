/*
 * FinAI – מסך 02 דף הבית: כל המספרים מגיעים מ-/api/home (כסף מדומה, מחירים סינתטיים).
 * אם הטעינה נכשלת לא מוצגים מספרים כלל, כדי שלא יוצג מידע שאינו נכון.
 */
(function () {
  'use strict';

  var SCOPE = {
    total: { label: 'התיק הכולל', icon: 'account_balance' },
    short: { label: 'טווח קצר', icon: 'timelapse' },
    medium: { label: 'טווח בינוני', icon: 'event_note' }
  };
  // אמרלד = תקין, ענבר = בדיקת 5%, ארגמן = השהיית 10%
  var STATUS = {
    active: { text: 'תקין', icon: 'check_circle', cls: 'bg-primary/10 text-primary border-primary/30' },
    review: { text: 'בדיקה מחייבת (5%)', icon: 'rate_review', cls: 'bg-tertiary/10 text-tertiary border-tertiary/40' },
    paused: { text: 'כניסות מושהות (10%)', icon: 'pause_circle', cls: 'bg-error/10 text-error border-error/40' }
  };
  var NA = 'לא ניתן להערכה';
  var D, f, esc;

  function $(id) { return document.getElementById(id); }
  function setText(id, text) { $(id).textContent = text; }
  function ils(n) { return n == null ? NA : f.ils(n); }
  function tone(n) { return n == null ? 'text-on-surface-variant' : n < 0 ? 'text-error' : 'text-primary'; }
  function icon(name, cls) { return '<span aria-hidden="true" class="material-symbols-outlined ' + cls + '">' + name + '</span>'; }
  function scopeLabel(scope) { return SCOPE[scope] ? SCOPE[scope].label : 'לא ידוע'; }

  function row(label, value) {
    return '<div class="flex items-center justify-between gap-2 font-body-sm text-body-sm"><span class="text-on-surface-variant">' + label +
      '</span><span class="text-on-surface font-semibold tabular-nums">' + value + '</span></div>';
  }

  function badge(status) {
    var s = STATUS[status];
    return '<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border font-label-sm text-label-sm font-bold ' + s.cls + '">' + icon(s.icon, 'text-[14px]') + s.text + '</span>';
  }

  function unitCard(u, d) {
    var pnl = u.value == null ? null : u.value - u.capital;
    return '<article class="bg-surface-container border border-outline-variant rounded-lg p-space-md flex flex-col justify-between gap-space-sm">' +
      '<div><div class="flex flex-wrap items-center justify-between gap-1 text-on-surface-variant mb-space-xs">' +
      '<span class="font-label-md text-label-md flex items-center gap-1">' + icon(SCOPE[u.scope].icon, 'text-[16px] text-primary') + SCOPE[u.scope].label + '</span>' +
      '<span class="font-label-sm text-label-sm px-1.5 py-0.5 rounded bg-surface-container-highest border border-outline-variant tabular-nums ' + tone(pnl) + '">' +
      (pnl == null ? NA : f.signedIls(pnl) + ' (' + f.pct(pnl / u.capital) + ')') + '</span></div>' +
      '<div class="flex flex-wrap items-baseline gap-x-space-sm"><h2 class="font-numeric-metric text-numeric-metric text-on-surface tracking-tight tabular-nums">' + ils(u.value) + '</h2>' +
      '<span class="font-label-sm text-label-sm text-on-surface-variant">מתוך הון התחלתי ' + f.ils(u.capital) + '</span></div></div>' +
      '<div class="pt-space-sm border-t border-outline-variant/50 space-y-1">' + row('מזומן פנוי:', f.ils(u.cash)) + row('שווי המניות:', ils(u.positions)) +
      '<div class="pt-1 flex flex-wrap items-center justify-between gap-x-2 text-[11px] text-on-surface-variant border-t border-outline-variant/30 mt-1">' +
      '<span>מחירים: ' + (d.pricesAsOf ? f.dateTime(d.pricesAsOf) : 'אין') + '</span>' +
      '<span>שער דולר: ' + (d.fx ? '₪' + Number(d.fx.rate).toFixed(4) + ' · ' + f.dateTime(d.fx.as_of) : 'אין') + '</span></div></div></article>';
  }

  function actionCard(opts) {
    return '<article class="bg-surface-container border border-outline-variant rounded-lg p-space-md space-y-space-sm border-s-4 ' + (opts.quiet ? 'border-s-outline' : 'border-s-tertiary') + '">' +
      '<div class="flex flex-wrap items-center justify-between gap-space-sm"><h4 class="font-title text-title font-bold text-on-surface">' + opts.title + '</h4>' +
      '<span class="font-label-sm text-label-sm ' + (opts.quiet ? 'text-on-surface-variant' : 'text-tertiary') + '">' + opts.when + '</span></div>' +
      '<p class="font-body-md text-body-md text-on-surface-variant leading-relaxed">' + opts.text + '</p>' +
      (opts.href ? '<a class="inline-flex px-space-md py-1.5 rounded-lg border border-outline-variant text-on-surface font-label-md text-label-md hover:bg-surface-container-high transition-colors" href="' + opts.href + '">' + opts.link + '</a>' : '') + '</article>';
  }

  function recTitle(r) {
    return esc(r.stocks.name) + ' (' + esc(r.stocks.ticker) + ') · ' + scopeLabel(r.scope) + (r.proposed_quantity ? ' · ' + Number(r.proposed_quantity) + ' יח׳' : '');
  }

  function renderActions(d) {
    var open = d.riskReviews.map(function (e) {
      return actionCard({
        title: 'בדיקת סיכון פתוחה: ' + scopeLabel(e.scope), when: 'נפתחה ' + f.dateTime(e.triggered_at),
        text: 'ירידה של ' + f.ils(Number(e.drawdown_ils)) + ' מההון ההתחלתי חצתה את סף ' + Number(e.level) + '%. ' + esc(e.action) + '.',
        href: '05-holdings.html', link: 'למסך ההחזקות'
      });
    }).concat(d.toDecide.map(function (r) {
      return actionCard({
        title: 'המלצה ממתינה: ' + recTitle(r), when: 'חלון התגובה עד ' + f.dateTime(r.response_window_ends),
        text: esc(r.rationale) + '. אישור אינו מבצע עסקה, וחלון התגובה אינו הבטחת תוקף.',
        href: '03-recommendation.html', link: 'למסך ההמלצות'
      });
    }), d.toExecute.map(function (r) {
      return actionCard({
        title: 'אושרה ולא בוצעה: ' + recTitle(r), when: 'הומלצה ' + f.dateTime(r.created_at),
        text: 'ביצוע מדומה דורש אישור נפרד ובדיקת תוקף מחודשת לפי נתונים עדכניים.',
        href: '04-simulated-execution.html', link: 'למסך הביצוע המדומה'
      });
    }));
    var missed = d.missed.map(function (r) {
      return actionCard({
        quiet: true, title: 'לא נענתה בזמן: ' + recTitle(r), when: 'החלון נסגר ' + f.dateTime(r.response_window_ends),
        text: 'חלון התגובה הסתיים בלי תשובה, ולכן לא בוצעה עסקה.'
      });
    });
    setText('home-actions-title', open.length ? 'דורש את תשומת ליבך (' + open.length + ')' : 'אין פעולות שממתינות לך');
    $('home-actions').innerHTML = open.concat(missed).join('');
  }

  function renderDecisions(d) {
    var c = d.decisions, box = function (label, n, cls) {
      return '<div class="bg-surface-container-low p-2.5 rounded border border-outline-variant flex flex-col"><span class="font-label-sm text-label-sm ' + cls + '">' + label +
        '</span><span class="font-headline-md text-headline-md font-bold mt-1 tabular-nums ' + cls + '">' + n + '</span></div>';
    };
    $('home-decisions').innerHTML = box('סך הכול', c.recommend + c.follow + c.reject, 'text-on-surface') + box('להמליץ', c.recommend, 'text-primary') +
      box('להמשיך לעקוב', c.follow, 'text-tertiary') + box('לפסול', c.reject, 'text-on-surface-variant');
  }

  function renderChart(d) {
    var total = d.units.filter(function (u) { return u.scope === 'total'; })[0];
    if (!total || d.history.length < 2) { $('home-chart').textContent = 'אין מספיק נתונים להצגת גרף'; return; }
    var lines = [
      { y: total.capital, label: 'הון התחלתי', color: '#86948a', cls: 'text-on-surface' },
      { y: total.capital - total.reviewThreshold, label: 'סף בדיקה 5%', color: '#ffb95f', cls: 'text-tertiary' },
      { y: total.capital - total.pauseThreshold, label: 'סף השהיה 10%', color: '#ffb4ab', cls: 'text-error' }
    ];
    var values = d.history.map(function (p) { return p.value; });
    var all = values.concat(lines.map(function (l) { return l.y; }));
    var lo = Math.min.apply(null, all), hi = Math.max.apply(null, all), pad = (hi - lo) * 0.08;
    lo -= pad; hi += pad;
    var t0 = Date.parse(d.history[0].at), t1 = Date.parse(d.history[d.history.length - 1].at);
    var y = function (v) { return (hi - v) / (hi - lo) * 100; };
    var path = d.history.map(function (p, i) { return (i ? 'L' : 'M') + ((Date.parse(p.at) - t0) / (t1 - t0) * 100).toFixed(2) + ' ' + y(p.value).toFixed(2); }).join(' ');
    var last = values[values.length - 1];
    $('home-chart').innerHTML = '<div class="relative h-56" dir="ltr"><div class="absolute inset-y-0 start-0 w-14 text-[11px] tabular-nums" aria-hidden="true">' +
      lines.map(function (l) { return '<span class="absolute -translate-y-1/2 ' + l.cls + '" style="top:' + y(l.y).toFixed(2) + '%">' + f.ils(l.y) + '</span>'; }).join('') + '</div>' +
      '<svg class="absolute inset-y-0 start-14 h-full" style="width:calc(100% - 3.5rem)" viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="שווי התיק מ-' +
      f.date(d.history[0].at) + ' עד ' + f.date(d.history[d.history.length - 1].at) + ': מ-' + f.ils(values[0]) + ' ל-' + f.ils(last) +
      ', שפל ' + f.ils(Math.min.apply(null, values)) + ', שיא ' + f.ils(Math.max.apply(null, values)) + '">' +
      lines.map(function (l) { return '<line x1="0" x2="100" y1="' + y(l.y).toFixed(2) + '" y2="' + y(l.y).toFixed(2) + '" stroke="' + l.color + '" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>'; }).join('') +
      '<path d="' + path + '" fill="none" stroke="#4edea3" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg></div>' +
      '<div class="flex justify-between text-[11px] text-on-surface-variant tabular-nums mt-1" style="padding-inline-end:3.5rem" dir="rtl"><span>' + f.date(d.history[d.history.length - 1].at) + '</span><span>' + f.date(d.history[0].at) + '</span></div>';
    $('home-chart-legend').innerHTML = [{ label: 'שווי התיק (' + f.ils(last) + ')', color: '#4edea3' }].concat(lines).map(function (l) {
      return '<span class="flex items-center gap-1"><span class="w-3 h-0.5" style="background:' + l.color + '"></span>' + l.label + '</span>';
    }).join('');
  }

  function renderRisk(d) {
    $('home-risk').innerHTML = d.units.map(function (u) {
      var cell = function (html, cls) { return '<td class="py-3 px-space-sm tabular-nums ' + cls + '">' + html + '</td>'; };
      var limit = function (t) { return f.ils(t) + ' <span class="text-[11px]">(שווי ' + f.ils(u.capital - t) + ')</span>'; };
      return '<tr><th scope="row" class="py-3 px-space-sm text-start font-medium text-on-surface">' + SCOPE[u.scope].label + '</th>' +
        cell(f.ils(u.capital), 'text-on-surface') +
        cell(u.drawdown == null ? NA : f.ils(u.drawdown) + ' (' + f.pct(u.drawdown / u.capital).replace('+', '') + ')', 'font-bold ' + (u.drawdown > 0 ? 'text-error' : 'text-on-surface')) +
        cell(limit(u.reviewThreshold), 'text-on-surface-variant') + cell(limit(u.pauseThreshold), 'text-on-surface-variant') +
        '<td class="py-3 px-space-sm text-center">' + badge(u.status) + '</td></tr>';
    }).join('');
    var flagged = d.units.filter(function (u) { return u.status !== 'active'; });
    var el = $('home-risk-summary');
    el.textContent = flagged.length ? 'דורש טיפול: ' + flagged.map(function (u) { return SCOPE[u.scope].label; }).join(', ') : 'כל התיקים במצב תקין';
    el.className = 'font-label-sm text-label-sm ' + (flagged.some(function (u) { return u.status === 'paused'; }) ? 'text-error' : flagged.length ? 'text-tertiary' : 'text-primary');
  }

  function renderAgents(d) {
    var r = d.latestRecommendation, u = d.user;
    var fast = u && u.fast_window_until && Date.parse(u.fast_window_until) > Date.now();
    var card = function (letter, title, rows) {
      return '<article class="bg-surface-container border border-outline-variant rounded-lg p-space-md space-y-space-sm"><div class="flex items-center gap-2">' +
        '<span aria-hidden="true" class="h-8 w-8 shrink-0 rounded-full bg-surface-container-highest border border-primary/30 flex items-center justify-center font-bold text-primary">' + letter + '</span>' +
        '<h4 class="font-label-md text-label-md font-bold text-on-surface">סוכן ' + letter + ': ' + title + '</h4></div>' +
        '<dl class="space-y-1 font-body-sm text-body-sm pt-space-xs border-t border-outline-variant/40">' + rows.map(function (x) {
          return '<div><dt class="inline text-on-surface-variant">' + x[0] + ': </dt><dd class="inline text-on-surface font-medium">' + esc(x[1] == null ? 'אין נתון' : x[1]) + '</dd></div>';
        }).join('') + '</dl></article>';
    };
    $('home-agents').innerHTML = card('א׳', 'שוק ונתונים', [['מניות במעקב', d.stocksTracked], ['מחירים אחרונים', d.pricesAsOf && f.dateTime(d.pricesAsOf)]]) +
      card('ב׳', 'חדשות ואירועים', [['עובדה אחרונה', r && r.agent_b_fact], ['פרשנות', r && r.agent_b_interpretation]]) +
      card('ג׳', 'פרופיל וזמינות', [['זמינות', u && u.availability], ['חלון תגובה', u && u.response_window_minutes + ' דקות' + (fast ? ' · חלון מהיר עד ' + f.dateTime(u.fast_window_until) : '')], ['מדיניות פיזור', d.policyStatus]]) +
      card('ד׳', 'תכלול והכרעה', [['הכרעה אחרונה', r && r.stocks.ticker + ' – ' + r.agent_d_decision], ['מועד', r && f.dateTime(r.created_at)], ['נימוק', r && r.rationale]]);
    setText('home-availability', u ? u.availability + ' · חלון תגובה ' + u.response_window_minutes + ' דקות' : 'זמינות לא ידועה');
  }

  function render(d) {
    $('home-units').innerHTML = d.units.map(function (u) { return unitCard(u, d); }).join('');
    renderActions(d);
    renderDecisions(d);
    renderChart(d);
    renderRisk(d);
    renderAgents(d);
    if (d.experimentEnd) {
      var days = Math.ceil((Date.parse(d.experimentEnd) - Date.now()) / 86400000);
      setText('home-days-left', days > 0 ? ' | נותרו ' + days + ' ימים' : ' | הניסוי הסתיים');
    }
    setText('home-status', 'נתונים חיים מ-Neon · כסף מדומה · מחירים סינתטיים (לא נתוני שוק)');
  }

  /** התראה אחת לכל המלצה חדשה שבאמת מחכה לתשובה. */
  function notify(d) {
    var r = d.toDecide[0], id = r && 'REC-' + r.id;
    if (!r || !r.proposed_amount_ils || !window.FinAIAlerts) return;
    try {
      if (localStorage.getItem('finai.alerts.last') === id) return;
      localStorage.setItem('finai.alerts.last', id);
    } catch (e) { return; }
    window.FinAIAlerts.notifyNewOpportunity({
      id: id, version: r.version, symbol: r.stocks.ticker, name: r.stocks.name, exchange: r.stocks.exchange,
      scope: r.scope, amount: r.proposed_amount_ils, createdAt: r.created_at
    });
  }

  function load() {
    setText('home-status', 'טוען נתונים…');
    $('home-retry').classList.add('hidden');
    D.get('home').then(function (d) {
      $('home-content').classList.remove('hidden');
      render(d);
      notify(d);
    }).catch(function (err) {
      console.error('[FinAI] home data failed:', err);
      $('home-content').classList.add('hidden');
      setText('home-status', 'לא ניתן לטעון את נתוני התיק כרגע. לא מוצגים מספרים עד שהטעינה תצליח.');
      $('home-retry').classList.remove('hidden');
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    D = window.FinAIData; f = D.fmt; esc = D.esc;
    $('home-retry').addEventListener('click', load);
    load();
  });
})();
