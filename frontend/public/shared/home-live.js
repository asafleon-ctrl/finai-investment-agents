/*
 * FinAI – מסך 02 דף הבית: כל המספרים מגיעים מ-/api/home (כסף מדומה, מחירי סגירה אמיתיים).
 * מחיר חסר מוצג כחסר, ומחיר לא עדכני מוצג עם הסתייגות.
 * אם הטעינה נכשלת לא מוצגים מספרים כלל, כדי שלא יוצג מידע שאינו נכון.
 */
(function () {
  'use strict';

  var SCOPE = {
    total: { label: 'התיק הכולל', the: 'התיק כולו', icon: 'account_balance' },
    short: { label: 'טווח קצר', the: 'הטווח הקצר', icon: 'timelapse' },
    medium: { label: 'טווח בינוני', the: 'הטווח הבינוני', icon: 'event_note' }
  };
  // מה כל חברה עושה, במילים פשוטות. במסד הנתונים אין תיאור, ולכן חברה שאינה כאן מוצגת בלי תיאור.
  var ABOUT = {
    AAPL: 'טלפונים, מחשבים ושירותים דיגיטליים', MSFT: 'תוכנה ושירותי ענן', NVDA: 'שבבים למחשוב ולבינה מלאכותית',
    JNJ: 'תרופות וציוד רפואי', NICE: 'תוכנה לארגונים, בעיקר לשירות לקוחות', NVMI: 'ציוד מדידה לייצור שבבים',
    TEVA: 'תרופות', TSEM: 'ייצור שבבים', ESLT: 'מערכות ביטחוניות', ICL: 'דשנים וכימיקלים',
    LUMI: 'בנק', POLI: 'בנק', MGDL: 'ביטוח וחיסכון'
  };
  // אמרלד = תקין, ענבר = בדיקת 5%, ארגמן = השהיית 10%
  var STATUS = {
    active: { text: 'תקין', icon: 'check_circle', cls: 'bg-primary/10 text-primary border-primary/30' },
    review: { text: 'בדיקה מחייבת (5%)', icon: 'rate_review', cls: 'bg-tertiary/10 text-tertiary border-tertiary/40' },
    paused: { text: 'כניסות מושהות (10%)', icon: 'pause_circle', cls: 'bg-error/10 text-error border-error/40' },
    unknown: { text: 'לא ניתן להערכה', icon: 'help', cls: 'bg-surface-container text-on-surface-variant border-outline-variant' }
  };
  var NA = 'לא ניתן להערכה';
  var D, f, esc, stocks = [];

  function $(id) { return document.getElementById(id); }
  function setText(id, text) { $(id).textContent = text; }
  function ils(n) { return n == null ? NA : f.ils(n); }
  function tone(n) { return n == null ? '' : n < 0 ? 'down' : 'up'; }
  function change(value, base) {
    if (value == null) return NA;
    var d = value - base;
    return (d < 0 ? '▼ ירידה של ' : d > 0 ? '▲ עלייה של ' : 'ללא שינוי: ') + f.ils(Math.abs(d)) + ' (' + f.pct(d / base).replace(/[+\-−‎‏]/g, '') + ')';
  }
  function icon(name, cls) { return '<span aria-hidden="true" class="material-symbols-outlined ' + cls + '">' + name + '</span>'; }
  function scopeLabel(scope) { return SCOPE[scope] ? SCOPE[scope].label : 'לא ידוע'; }

  function badge(status) {
    var s = STATUS[status];
    return '<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border font-label-sm text-label-sm font-bold ' + s.cls + '">' + icon(s.icon, 'text-[14px]') + s.text + '</span>';
  }

  function stampLine(d) {
    var missing = (d.units.filter(function (u) { return u.scope === 'total'; })[0] || {}).missing || [];
    return ['מחירים (Alpha Vantage): ' + (d.pricesAsOf ? f.dateTime(d.pricesAsOf) : 'אין') + (missing.length ? ' · חסר: ' + missing.join(', ') : ''),
      'שער דולר (בנק ישראל): ' + (d.fx ? '₪' + Number(d.fx.rate).toFixed(4) + ' · ' + f.dateTime(d.fx.as_of) + (d.fx.current ? '' : ' · לא עדכני') : 'חסר')];
  }

  /** למה אין שווי, או למה אסור לסמוך עליו. */
  function caveat(u) {
    if (u.value == null) return 'חסר מחיר או שער: ' + (u.missing || []).join(', ');
    return u.stale ? 'לפי מחירים או שער שאינם עדכניים' : '';
  }

  function kv(label, value) { return '<div class="kv"><span>' + label + '</span><b>' + value + '</b></div>'; }

  function unitCard(u, d) {
    var stamp = stampLine(d);
    return '<article class="card"><div class="top"><h3 aria-level="2">' + icon(SCOPE[u.scope].icon, 'head') + SCOPE[u.scope].label + '</h3>' +
      '<span class="pill ' + tone(u.value == null ? null : u.value - u.capital) + '">' + change(u.value, u.capital) + '</span></div>' +
      '<p><span class="big">' + ils(u.value) + '</span> <span class="stamp">מתוך הון התחלתי ' + f.ils(u.capital) + '</span></p>' +
      kv('מזומן פנוי:', f.ils(u.cash)) + kv('שווי המניות:', ils(u.positions)) +
      (caveat(u) ? '<p class="stamp">' + esc(caveat(u)) + '</p>' : '') +
      '<div class="foot"><span>' + esc(stamp[0]) + '</span><span>' + esc(stamp[1]) + '</span></div></article>';
  }

  function renderHeadline(d) {
    var total = d.units.filter(function (u) { return u.scope === 'total'; })[0];
    if (!total) return;
    setText('home-headline', total.value == null ? 'שווי התיק: ' + NA : 'התיק שלך שווה ' + f.ils(total.value));
    setText('home-change', total.value == null ? caveat(total) : change(total.value, total.capital) + ' מתוך ' + f.ils(total.capital) + (total.stale ? ' · ' + caveat(total) : ''));
    $('home-change').className = tone(total.value == null ? null : total.value - total.capital);
    setText('home-stamp', stampLine(d).join(' · '));
  }

  function flaggedUnit(u) { return u.status === 'review' || u.status === 'paused'; }

  function renderAlert(d) {
    $('home-risk-alert').innerHTML = d.units.filter(flaggedUnit).map(function (u) {
      var paused = u.status === 'paused';
      return '<div class="card alert ' + (paused ? 'stop' : '') + '">' + icon(paused ? 'pause_circle' : 'rate_review', 'head') + '<p><strong>' +
        (paused ? 'הקניות ב' + SCOPE[u.scope].label + ' מושהות.</strong> הירידה עברה את סף 10% (' + f.ils(u.pauseThreshold) + '). עלייה במחיר לא מבטלת את ההשהיה בלי החלטה מפורשת.'
          : SCOPE[u.scope].the + ' דורש בדיקה.</strong> הירידה עברה את סף 5% (' + f.ils(u.reviewThreshold) + '). קניות עדיין אפשריות, ובירידה של ' + f.ils(u.pauseThreshold) + ' הן יושהו.') +
        '</p></div>';
    }).join('');
  }

  function actionCard(opts) {
    return '<article class="card' + (opts.quiet ? ' quiet' : '') + '"><div class="top"><h3>' + opts.title + '</h3><span class="stamp">' + opts.when + '</span></div>' +
      '<p>' + opts.text + '</p>' + (opts.href ? '<a class="go" href="' + opts.href + '">' + opts.link + ' ‹</a>' : '') + '</article>';
  }

  function recTitle(r) {
    return '<span class="term">' + scopeLabel(r.scope) + '</span> ' + esc(r.stocks.name) + ' (' + esc(r.stocks.ticker) + ')' + (r.proposed_quantity ? ' · ' + Number(r.proposed_quantity) + ' יח׳' : '');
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
    setText('home-badge', d.toDecide.length ? String(d.toDecide.length) : '');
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

  // ---------- קו לכל מניה ----------
  function points(s) { return s.series.map(function (p) { return { t: Date.parse(p.at), v: p.pct * 100 }; }); }
  function last(s) { return s.series[s.series.length - 1].pct; }
  function arrow(n) { return n < 0 ? '▼ ' : '▲ '; }
  function pctText(n) { return Math.abs(n * 100).toFixed(1) + '%'; }

  function stockLabel(s) {
    var twice = stocks.filter(function (o) { return o.ticker === s.ticker; }).length > 1;
    return s.name + (twice ? ' (' + SCOPE[s.scope].label + ')' : '');
  }

  function renderStocks(d) {
    stocks = d.holdings;
    if (!stocks.length) {
      $('home-lines').innerHTML = '<p class="stamp" dir="rtl">אין כרגע מניות בתיק.</p>';
      $('home-chips').innerHTML = '';
      return;
    }
    var W = $('home-lines').clientWidth || 700, H = W < 500 ? 280 : 360, left = 46, right = W < 500 ? 84 : 110, top = 12, bottom = 26;
    var all = [], times = [];
    stocks.forEach(function (s) { points(s).forEach(function (p) { all.push(p.v); times.push(p.t); }); });
    var hi = Math.max.apply(null, all.concat(1)), lo = Math.min.apply(null, all.concat(-1));
    var step = Math.max(1, Math.ceil((hi - lo) / 6));
    hi = Math.ceil(hi / step) * step; lo = Math.floor(lo / step) * step;
    var t0 = Math.min.apply(null, times), t1 = Math.max.apply(null, times);
    var x = function (t) { return (left + (t - t0) / (t1 - t0 || 1) * (W - left - right)).toFixed(1); };
    var y = function (v) { return +(top + (hi - v) / (hi - lo) * (H - top - bottom)).toFixed(1); };
    var svg = '<svg width="' + W + '" height="' + H + '" role="img" aria-label="השינוי באחוזים בכל מניה מאז הקנייה. הפרטים בכפתורים שמתחת לגרף.">';
    for (var v = lo; v <= hi; v += step) {
      svg += '<line class="' + (v === 0 ? 'zero' : 'grid') + '" x1="' + left + '" x2="' + (W - right) + '" y1="' + y(v) + '" y2="' + y(v) + '"/>' +
        '<text class="axis" text-anchor="end" x="' + (left - 6) + '" y="' + (y(v) + 4) + '">' + (v > 0 ? '+' : '') + v + '%</text>';
    }
    svg += '<text class="axis" x="' + left + '" y="' + (H - 6) + '">' + f.date(t0).slice(0, 5) + '</text>' +
      '<text class="axis" text-anchor="end" x="' + (W - right) + '" y="' + (H - 6) + '">' + f.date(t1).slice(0, 5) + '</text>';
    // שמות בקצה הקווים, בהפרש קבוע כדי שלא יעלו זה על זה
    var labelY = [], prev = -Infinity;
    stocks.map(function (s, i) { return [y(last(s) * 100), i]; }).sort(function (a, b) { return a[0] - b[0]; })
      .forEach(function (p) { prev = Math.max(p[0], prev + 18); labelY[p[1]] = prev; });
    stocks.forEach(function (s, i) {
      var pts = points(s), end = pts[pts.length - 1], cls = s.value == null ? '' : last(s) < 0 ? 'down' : 'up';
      var path = pts.map(function (p, j) { return (j ? 'L' : 'M') + x(p.t) + ' ' + y(p.v); }).join(' ');
      svg += '<g class="series ' + cls + '" data-stock="' + i + '"><path class="hit" d="' + path + '"/><path class="ln" d="' + path + '"/>' +
        '<circle r="4" cx="' + x(end.t) + '" cy="' + y(end.v) + '"/>' +
        '<text text-anchor="end" x="' + (W - 4) + '" y="' + (labelY[i] + 4) + '">' + (s.value == null ? 'חסר: ' : arrow(last(s))) + esc(s.name.length <= 10 ? s.name : s.ticker) + '</text></g>';
    });
    $('home-lines').innerHTML = svg + '</svg>';
    $('home-chips').innerHTML = stocks.map(function (s, i) {
      return '<button type="button" class="chip ' + (s.value == null ? '' : tone(s.value - s.cost)) + '" data-stock="' + i + '">' + esc(stockLabel(s)) + ' ' +
        (s.value == null ? 'מחיר חסר' : arrow(s.value - s.cost) + pctText(s.value / s.cost - 1) + (s.stale ? ' (לא עדכני)' : '')) + '</button>';
    }).join('');
  }

  function openStock(e) {
    var hit = e.target.closest('[data-stock]');
    if (!hit) return;
    var i = Number(hit.getAttribute('data-stock')), s = stocks[i];
    var diff = s.value == null ? null : s.value - s.cost;
    setText('home-stock-name', s.name + ' (' + s.ticker + ')');
    setText('home-stock-term', SCOPE[s.scope].label + ' · ' + Number(s.quantity) + ' יח׳');
    setText('home-stock-about', ABOUT[s.ticker] ? 'מה החברה עושה: ' + ABOUT[s.ticker] + '.' : 'אין עדיין תיאור של החברה.');
    setText('home-stock-value', s.value == null ? 'מחיר חסר' : f.ils(s.value));
    setText('home-stock-cost', f.ils(s.cost));
    setText('home-stock-diff', diff == null ? NA : (diff < 0 ? '▼ הפסד ' : '▲ רווח ') + f.ils(Math.abs(diff)) + ' (' + pctText(diff / s.cost) + ')');
    $('home-stock-diff').className = tone(diff);
    setText('home-stock-stamp', s.priceAsOf
      ? 'מחיר סגירה מ-' + f.dateTime(s.priceAsOf) + ' · ' + s.priceSource + ' · נשלף ' + f.dateTime(s.priceFetchedAt) + (s.stale ? ' · לא עדכני' : '')
      : 'אין מחיר ממקור אמיתי');
    $('home-lines').querySelectorAll('.series').forEach(function (g) {
      g.classList.toggle('on', g.getAttribute('data-stock') === String(i));
    });
    $('home-lines').classList.add('picked');
    $('home-stock').showModal();
  }

  function renderChart(d) {
    var total = d.units.filter(function (u) { return u.scope === 'total'; })[0];
    if (!total || d.history.length < 2) { $('home-chart').textContent = 'אין מספיק נתונים להצגת גרף'; return; }
    var lines = [
      { y: total.capital, label: 'איפה התחלנו', color: '#86948a', cls: 'text-on-surface' },
      { y: total.capital - total.reviewThreshold, label: 'בדיקה (5%)', color: '#ffb95f', cls: 'text-tertiary' },
      { y: total.capital - total.pauseThreshold, label: 'עצירת קניות (10%)', color: '#ffb4ab', cls: 'text-error' }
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
        cell(u.drawdown == null ? NA : f.ils(u.drawdown) + ' (' + f.pct(u.drawdown / u.capital).replace('+', '') + ')' + (u.stale ? ' · לא עדכני' : ''), 'font-bold ' + (u.drawdown > 0 ? 'text-error' : 'text-on-surface')) +
        cell(limit(u.reviewThreshold), 'text-on-surface-variant') + cell(limit(u.pauseThreshold), 'text-on-surface-variant') +
        '<td class="py-3 px-space-sm text-center">' + badge(u.status) + '</td></tr>';
    }).join('');
    var flagged = d.units.filter(flaggedUnit);
    var unknown = d.units.some(function (u) { return u.status === 'unknown'; });
    var el = $('home-risk-summary');
    el.textContent = flagged.length ? 'דורש טיפול: ' + flagged.map(function (u) { return SCOPE[u.scope].label; }).join(', ')
      : unknown ? 'אי אפשר לקבוע את מצב הסיכון: מחיר חסר או לא עדכני' : 'כל התיקים במצב תקין';
    el.className = 'font-label-sm text-label-sm ' + (flagged.some(function (u) { return u.status === 'paused'; }) ? 'text-error' : flagged.length || unknown ? 'text-tertiary' : 'text-primary');
  }

  function renderAgents(d) {
    var r = d.latestRecommendation, u = d.user;
    var fast = u && u.fast_window_until && Date.parse(u.fast_window_until) > Date.now();
    var card = function (letter, title, rows) {
      return '<article class="card agent"><h3><span class="glyph" aria-hidden="true">' + letter + '</span>' + title + '</h3><dl>' + rows.map(function (x) {
        return '<div><dt>' + x[0] + ': </dt><dd>' + esc(x[1] == null ? 'אין נתון' : x[1]) + '</dd></div>';
      }).join('') + '</dl></article>';
    };
    $('home-agents').innerHTML = card('א׳', 'מה קורה בשוק?', [['מניות במעקב', d.stocksTracked], ['מחירים אחרונים', d.pricesAsOf && f.dateTime(d.pricesAsOf)]]) +
      card('ב׳', 'מה קורה בעולם?', [['עובדה אחרונה', r && r.agent_b_fact], ['פרשנות', r && r.agent_b_interpretation]]) +
      card('ג׳', 'מה מתאים לך?', [['זמינות', u && u.availability], ['חלון תגובה', u && u.response_window_minutes + ' דקות' + (fast ? ' · חלון מהיר עד ' + f.dateTime(u.fast_window_until) : '')], ['מדיניות פיזור', d.policyStatus]]) +
      card('ד׳', 'מה כדאי לעשות?', [['הכרעה אחרונה', r && r.stocks.ticker + ' – ' + r.agent_d_decision], ['מועד', r && f.dateTime(r.created_at)], ['נימוק', r && r.rationale]]);
    setText('home-availability', u ? u.availability + ' · חלון תגובה ' + u.response_window_minutes + ' דקות' : 'זמינות לא ידועה');
  }

  function render(d) {
    renderHeadline(d);
    $('home-units').innerHTML = d.units.filter(function (u) { return u.scope !== 'total'; }).map(function (u) { return unitCard(u, d); }).join('');
    renderAlert(d);
    renderStocks(d);
    renderActions(d);
    renderDecisions(d);
    renderChart(d);
    renderRisk(d);
    renderAgents(d);
    if (d.experimentEnd) {
      var days = Math.ceil((Date.parse(d.experimentEnd) - Date.now()) / 86400000);
      setText('home-days-left', days > 0 ? ' | נותרו ' + days + ' ימים' : ' | הניסוי הסתיים');
    }
    setText('home-status', 'נתונים חיים מ-Neon · כסף מדומה · מחירי סגירה יומיים, לא מחירים בזמן אמת');
    $('home-refresh').classList[d.operator ? 'remove' : 'add']('hidden');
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
      id: id, recommendationId: r.id, action: r.action, version: r.version, symbol: r.stocks.ticker, name: r.stocks.name, exchange: r.stocks.exchange,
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
      setText('home-headline', 'דף הבית');
      setText('home-change', '');
      setText('home-status', 'לא ניתן לטעון את נתוני התיק כרגע. לא מוצגים מספרים עד שהטעינה תצליח.');
      $('home-retry').classList.remove('hidden');
    });
  }

  function refreshSummary(r) {
    // שם המניה עם תאריך הסגירה שיש לה, ואזהרה כשזו לא הסגירה של יום המסחר האחרון.
    function dated(ticker) {
      var date = (r.dates || {})[ticker];
      if (!date) return ticker;
      var behind = (r.behind || []).indexOf(ticker) >= 0 ? ' – מחיר הסגירה האחרון עוד לא פורסם' : '';
      return ticker + ' (סגירה ' + date.split('-').reverse().join('.') + behind + ')';
    }
    var parts = [r.updated.length ? 'עודכנו: ' + r.updated.map(dated).join(', ') : 'לא נוספו מחירי מניות'];
    if (r.current.length) parts.push('כבר עדכניים: ' + r.current.map(dated).join(', '));
    if (r.failed.length) parts.push('לא התקבל מחיר: ' + r.failed.join(', '));
    if (r.unsupported.length) parts.push('אין עדיין מקור מחירים: ' + r.unsupported.join(', '));
    if (r.noPriceKey) parts.push('לא הוגדר מפתח למחירי מניות');
    parts.push(r.fx ? 'שער הדולר עודכן' : 'שער הדולר לא התקבל');
    return parts.join(' · ');
  }

  function refreshPrices() {
    var button = $('home-refresh');
    button.disabled = true;
    setText('home-refresh-result', 'מעדכן מחירים…');
    D.post('market/refresh', {}).then(function (r) {
      setText('home-refresh-result', refreshSummary(r));
    }, function (err) {
      setText('home-refresh-result', err.code === 'already_running' ? 'עדכון כבר רץ. אפשר לנסות שוב בעוד רגע.' : 'עדכון המחירים נכשל. אפשר לנסות שוב.');
    }).then(function () {
      button.disabled = false;
      load();
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    D = window.FinAIData; f = D.fmt; esc = D.esc;
    $('home-refresh').addEventListener('click', refreshPrices);
    $('home-retry').addEventListener('click', load);
    $('home-stocks').addEventListener('click', openStock);
    $('home-stock').addEventListener('close', function () { $('home-lines').classList.remove('picked'); });
    load();
  });
})();
