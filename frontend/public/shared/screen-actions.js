/*
 * FinAI – הפעולות של הכפתורים במסכים.
 *
 * כל כפתור מסומן ב-data-action, ולכל שם יש פונקציה ב-ACTIONS.
 * מעבר למסך אחר נעשה בקישור רגיל (<a href>), לא כאן.
 *
 * אין עדיין שמירה בשרת. לכן:
 *  - ביצוע, אישור מדיניות והקפאה לא מדווחים על הצלחה, אלא מסבירים שלא נשמר דבר.
 *  - זמינות, חלון מהיר ושגרה נשמרים בדפדפן הזה בלבד.
 */
(function () {
  'use strict';

  var ABSENT_KEY = 'finai.absentUntil';
  var AVAIL_KEY = 'finai.availability';
  var FAST_KEY = 'finai.fastUntil';
  var ROUTINE_KEY = 'finai.routine';
  var SIMPLE_NICE_KEY = 'finai.simpleNice';
  var SIMPLE_NVMI_KEY = 'finai.simpleNvmi';
  var LOCAL_NOTE = 'נשמר בדפדפן הזה בלבד.';

  /* ---------- עזרים ---------- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function read(key, fallback) {
    try { var v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
  }
  function write(key, value) {
    try {
      if (value == null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(value));
    } catch (e) { /* ignore */ }
  }
  function readTime(key) { var t = read(key, null); return typeof t === 'number' && t > 0 && t < 8.64e15 ? t : null; }
  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (text != null) e.textContent = text;
    return e;
  }
  function setText(sel, text) { $$(sel).forEach(function (e) { e.textContent = text; }); }
  // הטקסט של רכיב בלי שמות האייקונים
  function plain(node) {
    var copy = node.cloneNode(true);
    $$('.material-symbols-outlined, button', copy).forEach(function (i) { i.remove(); });
    return copy.textContent.replace(/\s+/g, ' ').trim();
  }
  function hhmm(ms) {
    return new Intl.DateTimeFormat('he-IL', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' }).format(new Date(ms));
  }

  /* ---------- הודעה קצרה וחלון הסבר ---------- */
  function toast(text) {
    var box = $('.finai-toast');
    if (!box) {
      box = el('div', { class: 'finai-toast', role: 'status' });
      document.body.appendChild(box);
    }
    box.textContent = text;
    box.classList.add('finai-toast-on');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { box.classList.remove('finai-toast-on'); }, 6000);
  }

  /** choices: [{ label, href } | { label, run }]. run שמחזיר false משאיר את החלון פתוח. */
  function dialog(title, lines, choices, field) {
    var d = el('dialog', { class: 'finai-dialog', 'aria-labelledby': 'finai-dialog-title' });
    d.appendChild(el('h2', { id: 'finai-dialog-title' }, title));
    lines.forEach(function (t) { d.appendChild(el('p', {}, t)); });
    if (field) d.appendChild(field);
    var row = el('div', { class: 'finai-dialog-actions' });
    (choices || []).forEach(function (c, i) {
      var b = c.href ? el('a', { href: c.href }, c.label) : el('button', { type: 'button' }, c.label);
      b.className = i === 0 ? 'finai-dialog-main' : '';
      if (c.run) b.addEventListener('click', function () { if (c.run() !== false) d.close(); });
      row.appendChild(b);
    });
    var close = el('button', { type: 'button' }, 'סגירה');
    close.addEventListener('click', function () { d.close(); });
    row.appendChild(close);
    d.appendChild(row);
    d.addEventListener('close', function () { d.remove(); });
    document.body.appendChild(d);
    d.showModal();
  }

  /** בוחר אחד מקבוצת כפתורים. העיצוב מגיע מ-aria-pressed ב-a11y.css. */
  function pick(btn, group) {
    group.forEach(function (b) { b.setAttribute('aria-pressed', String(b === btn)); });
  }

  function goTo(target) {
    if (!target) return;
    target.setAttribute('tabindex', '-1');
    target.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    target.focus({ preventScroll: true });
    target.classList.add('finai-flash');
    setTimeout(function () { target.classList.remove('finai-flash'); }, 1600);
  }

  /* ---------- ייצוא: רק מה שמוצג במסך ---------- */
  function csvCell(v) {
    var s = String(v);
    if (/^[=@\t\r]/.test(s) || (/^[+-]/.test(s) && !/^[+-][\d₪$.,%\s()+-]*$/.test(s))) s = "'" + s; // שאקסל לא יפרש כנוסחה
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function toCsv(rows) { return '\ufeff' + rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n'); }
  function download(name, text, type) {
    var url = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
    var a = el('a', { href: url, download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    toast('הקובץ ' + name + ' ירד. הוא כולל את הנתונים שמוצגים במסך (כסף מדומה).');
  }
  function tableRows(table) {
    return $$('tr', table).filter(function (tr) { return !tr.hidden; }).map(function (tr) {
      return $$('th,td', tr).map(plain);
    });
  }
  function reportCsv() {
    var rows = [['FinAI – כסף מדומה, נתוני דוגמה']];
    $$('main table').forEach(function (t) { rows.push([]); rows = rows.concat(tableRows(t)); });
    download('finai-report.csv', toCsv(rows), 'text/csv');
  }

  /* ---------- זמינות וחלון מהיר ---------- */
  function setAvailable(available, until) {
    write(ABSENT_KEY, available ? null : until || null);
    if (window.FinAIAlerts) window.FinAIAlerts.setAvailability(available);
    else write(AVAIL_KEY, available);
    showAvailability();
  }
  function showAvailability() {
    var available = read(AVAIL_KEY, true);
    var until = readTime(ABSENT_KEY);
    setText('[data-avail="title"]', available ? 'משתמש זמין כעת' : 'משתמש לא זמין');
    setText('[data-avail="heading"]', available ? 'סטטוס נוכחי: זמין כעת' : 'סטטוס נוכחי: לא זמין');
    var fast = fastUntil();
    setText('[data-avail="detail"]', !available
      ? (!until ? '' : until > Date.now() ? 'עד ' + hhmm(until) + '. ' : 'ההיעדרות המתוכננת הסתיימה. ') + 'הצעות חדשות ימתינו עד ללחיצה על ״חזרתי״.'
      : fast ? 'חלון מהיר פעיל עד ' + hhmm(fast) : 'חלון תגובה נוכחי: עד 60 דק׳');
  }
  function absent(until) {
    setAvailable(false, until);
    toast('סומן: לא זמין עד ' + hhmm(until) + '. הצעות חדשות ימתינו עד שתלחצו ״חזרתי״. ' + LOCAL_NOTE);
  }
  /** "HH:MM" → הפעם הבאה שהשעה הזו מגיעה, לפי שעון המחשב. */
  function nextTime(h, m) {
    var d = new Date();
    d.setHours(h, m, 0, 0);
    if (d <= new Date()) d.setDate(d.getDate() + 1);
    return d.getTime();
  }

  function fastUntil() {
    var t = readTime(FAST_KEY);
    if (t && t <= Date.now()) { write(FAST_KEY, null); t = null; }
    return t;
  }
  var fastTimer;
  function showFast() {
    var t = fastUntil();
    $$('[data-action="fast-toggle"]').forEach(function (s) { s.setAttribute('aria-checked', String(!!t)); });
    setText('[data-fast-label]', t ? 'פעיל עד ' + hhmm(t) : 'כבוי כעת');
    if (!t) $$('[data-action="fast-duration"]').forEach(function (b) { b.setAttribute('aria-pressed', 'false'); });
    clearTimeout(fastTimer);
    if (t) fastTimer = setTimeout(function () { showFast(); toast('החלון המהיר הסתיים. חזרנו לברירת המחדל: עד שעה.'); }, t - Date.now() + 50);
    showAvailability();
  }
  function startFast(minutes) {
    write(FAST_KEY, Date.now() + minutes * 60000);
    showFast();
    toast('חלון מהיר פעיל עד ' + hhmm(fastUntil()) + ', ואז חוזר לבד לברירת המחדל. ' + LOCAL_NOTE);
  }

  /* ---------- שגרה שבועית (מסך 06) ---------- */
  function routineCells() { return $$('[data-routine] > .grid').slice(1).reduce(function (all, row) { return all.concat($$(':scope > div', row).slice(1)); }, []); }
  function paintCell(cell, on) {
    cell.textContent = on ? 'זמין' : 'לא זמין';
    cell.classList.add('finai-slot');
    cell.setAttribute('data-on', String(on));
  }
  function loadRoutine() {
    var saved = (read(ROUTINE_KEY, null) || {});
    routineCells().forEach(function (c, i) { if (typeof saved[i] === 'boolean') paintCell(c, saved[i]); });
  }

  /* ---------- צ'אט (מסך 06) ---------- */
  function say(who, text) {
    var feed = $('[data-chat]');
    var row = el('div', { class: 'finai-chat ' + (who === 'user' ? 'finai-chat-user' : 'finai-chat-agent') });
    row.appendChild(el('div', { class: 'finai-chat-who' }, who === 'user' ? 'אתה' : 'מענה אוטומטי (לא AI)'));
    row.appendChild(el('div', { class: 'finai-chat-text' }, text));
    feed.appendChild(row);
    feed.scrollTop = feed.scrollHeight;
  }
  function chat(text) {
    say('user', text);
    var m = /(?:^|\s)עד\s*(?:השעה\s*)?(\d{1,2})(?::(\d{2}))?(?![\d:])/.exec(text);
    var h = m && Number(m[1]), min = m && Number(m[2] || 0);
    if (/^(?:אני\s+)?(?:כבר\s+)?חזרתי[\s.!]*$/.test(text)) {
      setAvailable(true);
      say('agent', 'סומן שחזרת. ' + LOCAL_NOTE);
    } else if (m && h < 24 && min < 60 && !/מחר/.test(text)) {
      var until = nextTime(h, min);
      dialog('הבנתי נכון?', ['לא זמין מעכשיו ועד ' + hhmm(until) + '.'], [{ label: 'כן, לעדכן', run: function () {
        absent(until);
        say('agent', 'עודכן: לא זמין עד ' + hhmm(until) + '. ' + LOCAL_NOTE);
      } }]);
    } else {
      say('agent', 'העוזר עדיין לא מחובר למודל AI, ולכן לא הבנתי את ההודעה. אפשר לכתוב למשל ״אני בפגישה עד 16:00״ או ״חזרתי״, או להשתמש בכפתורים שלמעלה.');
    }
  }

  /* ---------- סכום וכמות (מסך 04) ---------- */
  var PRICE = 684.5, CASH_SHORT = 3850, CASH_ALL = 6240, SHORT_CAPITAL = 20000;
  function quote(amount) {
    var units = Math.floor(amount / PRICE);
    var value = units * PRICE;
    var fee = units ? Math.max(2, Math.round(value * 0.08) / 100) : 0;
    return { units: units, value: value, fee: fee, total: value + fee, left: amount - value, share: value / SHORT_CAPITAL };
  }
  function ils(n) { return '₪' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function parseAmount(s) { var t = String(s).replace(/[,\s₪]/g, ''); return /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN; }
  function recalc() {
    var input = $('#allocAmount');
    var amount = parseAmount(input.value);
    var error = !(amount > 0) ? 'יש להזין סכום גדול מאפס.'
      : amount > CASH_SHORT ? 'הסכום גבוה מהמזומן הפנוי בתיק הקצר (₪3,850).'
      : amount < PRICE ? 'הסכום נמוך ממחיר מניה אחת (₪684.50).' : '';
    input.setAttribute('aria-invalid', String(!!error));
    setText('#alloc-error', error);
    $$('[data-action="amount"]').forEach(function (b) { b.setAttribute('aria-pressed', String(Number(b.getAttribute('data-value')) === amount)); });
    $('[data-action="execute"]').disabled = !!error;
    if (error) return;
    var q = quote(amount), pct = (q.share * 100).toFixed(1) + '%';
    var values = {
      units: q.units === 1 ? 'מניה אחת' : q.units + ' מניות', value: ils(q.value), left: '+' + ils(q.left) + ' תישאר במזומן', share: pct,
      forecast: 'צפי לאחר ביצוע: ' + pct + ' (' + ils(q.value) + ' מתוך ₪20,000)', row: 'שווי מניות נרכשות (' + q.units + ' יח׳ NICE)',
      basis: q.units + ' × ₪684.50', fee: ils(q.fee), total: ils(q.total), after: ils(CASH_ALL - q.total), afterShort: ils(CASH_SHORT - q.total),
      cta: 'בצע רישום מדומה (קניית ' + q.units + ' יח׳ NICE ב-' + ils(q.total) + ')'
    };
    Object.keys(values).forEach(function (k) { setText('[data-calc="' + k + '"]', values[k]); });
    $('[data-calc-bar]').style.width = Math.min(100, q.share * 100) + '%';
  }

  /* ---------- סינון היומן (מסך 07) ---------- */
  var filters = { category: 'all', scope: 'all', from: '', to: '' };
  function applyFilters() {
    var q = $('#history-search').value.trim().toLowerCase();
    var shown = 0;
    $$('[data-event]').forEach(function (e) {
      var date = e.getAttribute('data-date'), scope = e.getAttribute('data-scope');
      var ok = (filters.category === 'all' || e.getAttribute('data-event') === filters.category) &&
        (filters.scope === 'all' || scope === 'all' || scope === filters.scope) &&
        (!filters.from || date >= filters.from) && (!filters.to || date <= filters.to) &&
        (!q || plain(e).toLowerCase().indexOf(q) !== -1);
      e.hidden = !ok;
      e.classList.toggle('hidden', !ok); // flex של Tailwind גובר על hidden
      if (ok) shown++;
    });
    setText('#history-count', shown ? shown + ' מתוך ' + $$('[data-event]').length + ' אירועים מוצגים' : 'לא נמצאו אירועים. אפשר לשנות את הסינון או ללחוץ ״איפוס״.');
  }
  function eventRows() {
    return $$('[data-event]').filter(function (e) { return !e.hidden; }).map(function (e) {
      return { id: e.getAttribute('data-id'), date: e.getAttribute('data-date'), scope: e.getAttribute('data-scope'), text: plain(e) };
    });
  }
  function dateField(label, value) {
    var wrap = el('label', {}, label + ' ');
    var input = el('input', { type: 'date', value: value });
    wrap.appendChild(input);
    return { wrap: wrap, input: input };
  }

  /* ---------- דוחות (מסך 08) ---------- */
  function showReport() {
    var tab = $('[data-action="report-tab"][aria-pressed="true"]').getAttribute('data-value');
    var hasData = $('#report-range').value === 'all';
    $$('[data-report]').forEach(function (s) { s.classList.toggle('hidden', !hasData || s.getAttribute('data-report') !== tab); });
    $('#report-no-data').classList.toggle('hidden', hasData);
  }

  /* ---------- 03: מה עוד מחכה לתשובה ---------- */
  function showSimple() {
    var badge = $('.fs-badge');
    if (!badge || !$('#simple-accepted')) return; // the home screen has its own badge, filled from live data
    var answer = read(SIMPLE_NICE_KEY, null);
    var waiting = (answer ? 0 : 1) + (read(SIMPLE_NVMI_KEY, false) ? 0 : 1);
    badge.textContent = waiting || '';
    badge.setAttribute('aria-label', waiting + ' הצעות ממתינות');
    setText('.fs h1', waiting === 0 ? 'אין הצעות שמחכות לך' : waiting === 1 ? 'יש הצעה אחת שמחכה לך' : 'יש 2 דברים שמחכים להחלטה שלך');
    $$('[data-action="simple-answer"]').forEach(function (b) { b.hidden = (b.id === 'simple-undo') !== Boolean(answer); });
    $('#simple-accepted').hidden = answer !== 'accept';
    $('#simple-rejected').hidden = answer !== 'reject';
  }

  /* ---------- הפעולות ---------- */
  var ACTIONS = {
    // 03 – התצוגה הפשוטה
    'simple-forecast': function (b) {
      var panel = document.getElementById('simple-forecast');
      panel.hidden = !panel.hidden;
      b.setAttribute('aria-expanded', String(!panel.hidden));
      setText('#simple-forecast-label', panel.hidden ? 'הצגת תחזית' : 'הסתרת התחזית');
    },
    'simple-answer': function (b) {
      write(SIMPLE_NICE_KEY, b.getAttribute('data-value') || null);
      showSimple();
    },
    'simple-seen': function () { write(SIMPLE_NVMI_KEY, true); showSimple(); },

    'freeze': function () {
      var paused = !read(AVAIL_KEY, true);
      dialog('הקפאת מערכת', [
        'הקפאה רשמית של התיק עדיין לא מחוברת לשרת, ולכן סטטוס התיק לא משתנה. בכל מקרה, המערכת לא מבצעת עסקאות לבד.',
        paused ? 'התראות על הזדמנויות חדשות מושהות כרגע בדפדפן הזה.' : 'אפשר להשהות את ההתראות על הזדמנויות חדשות בדפדפן הזה, עד שתחזירו אותן.'
      ], [{ label: paused ? 'החזרת ההתראות' : 'השהיית ההתראות', run: function () {
        setAvailable(paused);
        toast(paused ? 'ההתראות חזרו לפעול.' : 'ההתראות הושהו. כדי להחזיר אותן: ״הקפאת מערכת״ או ״חזרתי״ בעוזר האישי.');
      } }]);
    },
    'print': function () { window.print(); },
    'scroll': function (b) { goTo(document.getElementById(b.getAttribute('data-value'))); },
    'section-tab': function (b) {
      pick(b, $$('[data-action="section-tab"]'));
      goTo(document.getElementById(b.getAttribute('data-value')));
    },

    // 01
    'edit-policy': function (b) {
      dialog(b.getAttribute('data-title'), [
        'שינוי בתקציב, ברמת הסיכון או במדיניות מחייב אישור מפורש ותיעוד של הסיבה. השמירה עדיין לא מחוברת לשרת, ולכן אי אפשר לשנות את הערכים כאן.',
        'הערכים שמוצגים במסך נשארים כמו שהם.'
      ]);
    },
    'approve-policy': function () {
      if (!$('#policy-ack').checked) { toast('כדי להמשיך, יש לסמן קודם שקראת ואישרת את מסגרת הניסוי.'); $('#policy-ack').focus(); return; }
      dialog('האישור עדיין לא נשמר', [
        'שמירת אישור המדיניות עדיין לא מחוברת לשרת. לכן המדיניות לא אושרה והניסוי לא הופעל.',
        'אפשר להמשיך לדף הבית ולראות את מצב התיק.'
      ], [{ label: 'לדף הבית', href: '02-home-v2.html' }]);
    },

    // 03
    'reason': function (b) {
      var was = b.getAttribute('aria-pressed') === 'true';
      pick(was ? null : b, $$('[data-action="reason"]'));
    },
    'reject': function (b) {
      var chosen = $('[data-action="reason"][aria-pressed="true"]');
      var reason = b.getAttribute('data-value') === 'skip' || !chosen ? '' : ' סיבה: ' + chosen.textContent.trim() + '.';
      $('#reject-fields').classList.add('hidden');
      $('#reject-done').classList.remove('hidden');
      setText('#reject-result', 'סימנת דחייה של ההצעה.' + reason + ' זו הדגמה: הדחייה לא נשמרה בשרת, לא בוצעה עסקה ולא השתנו מגבלות.');
      $('#reject-result').focus();
    },
    'reject-undo': function () {
      $('#reject-fields').classList.remove('hidden');
      $('#reject-done').classList.add('hidden');
      $('[data-action="reason"]').focus();
    },

    // 04
    'amount': function (b) { $('#allocAmount').value = Number(b.getAttribute('data-value')).toLocaleString('en-US'); recalc(); },
    'execute': function () {
      dialog('לא נרשמה עסקה', [
        'ההמלצה והמחיר במסך הזה הם דוגמה קבועה, ורישום ביצועים עדיין לא מחובר לשרת. לכן התיק והמזומן לא השתנו.',
        'כשזה יחובר, הרישום ידרוש מחיר עדכני ומדיניות פיזור מאושרת.'
      ], [{ label: 'למסך המדיניות', href: '01-onboarding-settings.html' }, { label: 'חזרה להמלצה', href: '03-recommendation.html' }]);
    },
    'check-price': function () {
      var price = parseAmount($('#repPrice').value), units = Number($('#repUnits').value), time = $('#repTime').value.trim();
      var ok = price > 0 && Number.isInteger(units) && units > 0 && /^([01]?\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(time);
      setText('#price-result', ok ? 'הפרטים תקינים: ' + units + ' יח׳, שעה ' + time + '. זו בדיקת מבנה בלבד: המחיר לא אומת מול הבורסה ולא נשמר.'
        : 'יש להזין מחיר וכמות גדולים מאפס (כמות במספר שלם), ושעה במבנה 10:43.');
    },

    // 05
    'export-holdings': function () {
      var table = $('#live-holdings-body').closest('table');
      download('finai-holdings.csv', toCsv([['FinAI – כסף מדומה', $('#live-status').textContent.trim()], []].concat(tableRows(table).map(function (r) { return r.length > 1 ? r.slice(0, -1) : r; }))), 'text/csv');
    },
    'dismiss-reduce': function (b) {
      b.disabled = true;
      b.textContent = 'ההמלצה סומנה כנדחתה';
      toast('זו הדגמה: הדחייה לא נשמרה בשרת, והפוזיציה לא השתנתה.');
    },

    // 01 + 06
    'fast-toggle': function (b) {
      if (fastUntil()) { write(FAST_KEY, null); showFast(); toast('החלון המהיר כובה. ברירת המחדל: עד שעה.'); return; }
      var minutes = Number(b.getAttribute('data-value'));
      var match = $('[data-action="fast-duration"][data-value="' + minutes + '"]');
      if (match) pick(match, $$('[data-action="fast-duration"]'));
      startFast(minutes);
    },
    'fast-duration': function (b) {
      pick(b, $$('[data-action="fast-duration"]'));
      startFast(Number(b.getAttribute('data-value')));
    },

    // 06
    'evening': function (b) { pick(b, $$('[data-action="evening"]')); },
    'evening-other': function () { $('#chat-input').focus(); toast('אפשר לכתוב את השעה בשורת ההודעה, למשל ״20:30״, ואז ללחוץ ״אשר עדכון זמינות״.'); },
    'confirm-availability': function () {
      var typed = /^([01]?\d|2[0-3]):[0-5]\d$/.exec($('#chat-input').value.trim());
      var chosen = $('[data-action="evening"][aria-pressed="true"]');
      var time = typed ? typed[0] : chosen && chosen.textContent.trim();
      if (!time) { toast('חסרה שעה: יש לבחור 18:00 או 20:00, או לכתוב שעה אחרת בשורת ההודעה.'); return; }
      if (typed) $('#chat-input').value = '';
      setText('#exception-title', 'חריג לדוגמה: מחר 09:00–13:00 הרצאות, ומחר בערב מ-' + time);
      $('#exception').classList.remove('hidden');
      setText('#exception-count', '1 מוגדר');
      toast('החריג עודכן ברשימה במסך הזה. זו הדגמה: הוא לא נשמר ביומן המערכת.');
    },
    'absent-hour': function () { absent(Date.now() + 3600000); },
    'absent-until': function () {
      var wrap = el('label', {}, 'לא זמין עד השעה ');
      var input = el('input', { type: 'time', required: '' });
      wrap.appendChild(input);
      dialog('עד מתי לא תהיו זמינים?', ['אם השעה כבר עברה היום, הכוונה למחר.'], [{ label: 'אישור', run: function () {
        var m = /^(\d\d):(\d\d)/.exec(input.value);
        if (!m) { input.focus(); return false; }
        absent(nextTime(Number(m[1]), Number(m[2])));
      } }], wrap);
    },
    'back': function (b) {
      setAvailable(true);
      toast('סומן שחזרת. הצעות שהמתינו יוצגו עכשיו, ויש לבדוק אותן מחדש. ' + LOCAL_NOTE);
      if (b.hasAttribute('data-once')) { b.disabled = true; b.textContent = 'סומן: חזרת לפעילות'; }
    },
    'mic': function () { $('#chat-input').focus(); toast('הקלטה קולית עדיין לא זמינה. אפשר להקליד את ההודעה.'); },
    'edit-routine': function (b) {
      var label = $('[data-label]', b), editing = b.getAttribute('aria-pressed') === 'true';
      b.setAttribute('aria-pressed', String(!editing));
      label.textContent = editing ? 'ערוך שגרה שבועית' : 'שמור שגרה';
      var cells = routineCells();
      if (editing) {
        var saved = (read(ROUTINE_KEY, null) || {});
        cells.forEach(function (c, i) {
          if (c.hasAttribute('data-on')) saved[i] = c.getAttribute('data-on') === 'true';
          ['role', 'tabindex', 'aria-label', 'data-action'].forEach(function (a) { c.removeAttribute(a); });
        });
        write(ROUTINE_KEY, saved);
        toast('השגרה עודכנה. ' + LOCAL_NOTE);
        return;
      }
      var heads = $$('[data-routine] > .grid')[0].children;
      cells.forEach(function (c) {
        var col = Array.prototype.indexOf.call(c.parentNode.children, c);
        c.setAttribute('role', 'button');
        c.setAttribute('tabindex', '0');
        c.setAttribute('data-action', 'slot');
        c.setAttribute('data-slot', 'יום ' + c.parentNode.children[0].textContent.trim() + ', ' + heads[col].textContent.trim());
        c.setAttribute('aria-label', c.getAttribute('data-slot') + ': ' + c.textContent.trim());
      });
      toast('לחצו על משבצת כדי להחליף בין ״זמין״ ל״לא זמין״, ואז על ״שמור שגרה״.');
    },
    'slot': function (c) {
      var on = c.hasAttribute('data-on') ? c.getAttribute('data-on') === 'true' : /^זמין/.test(c.textContent.trim());
      paintCell(c, !on);
      c.setAttribute('aria-label', c.getAttribute('data-slot') + ': ' + c.textContent);
    },
    'cancel-exception': function () {
      $('#exception').classList.add('hidden');
      setText('#exception-count', 'אין חריגים');
      toast('החריג הוסר מהרשימה במסך הזה. זו הדגמה, והיא לא נשמרת.');
    },

    // 07
    'filter-category': function (b) { pick(b, $$('[data-action="filter-category"]')); filters.category = b.getAttribute('data-value'); applyFilters(); },
    'filter-scope': function (b) { pick(b, $$('[data-action="filter-scope"]')); filters.scope = b.getAttribute('data-value'); applyFilters(); },
    'filter-range': function (b) {
      pick(b, $$('[data-action="filter-range"], [data-action="filter-custom"]'));
      filters.from = b.getAttribute('data-value'); filters.to = '';
      applyFilters();
    },
    'filter-custom': function (b) {
      var from = dateField('מתאריך', filters.from), to = dateField('עד תאריך', filters.to), box = el('div', { class: 'finai-dialog-fields' });
      box.appendChild(from.wrap); box.appendChild(to.wrap);
      dialog('טווח תאריכים', ['האירועים במסך הם דוגמה מהתאריכים 19.10.2026 עד 26.10.2026.'], [{ label: 'הצגה', run: function () {
        if (from.input.value && to.input.value && from.input.value > to.input.value) { to.input.focus(); toast('תאריך הסיום מוקדם מתאריך ההתחלה.'); return false; }
        pick(b, $$('[data-action="filter-range"], [data-action="filter-custom"]'));
        filters.from = from.input.value; filters.to = to.input.value;
        applyFilters();
      } }], box);
    },
    'filter-reset': function () {
      filters = { category: 'all', scope: 'all', from: '', to: '' };
      $('#history-search').value = '';
      ['filter-category', 'filter-scope', 'filter-range', 'filter-custom'].forEach(function (a) {
        $$('[data-action="' + a + '"]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.hasAttribute('data-default'))); });
      });
      applyFilters();
    },
    'export-history': function () {
      var rows = eventRows();
      dialog('ייצוא יומן', ['הקובץ יכלול את ' + rows.length + ' האירועים שמוצגים עכשיו. אלה נתוני דוגמה.'], [
        { label: 'CSV', run: function () { download('finai-history.csv', toCsv([['מזהה', 'תאריך', 'תיק', 'פרטים']].concat(rows.map(function (r) { return [r.id, r.date, r.scope, r.text]; }))), 'text/csv'); } },
        { label: 'JSON', run: function () { download('finai-history.json', JSON.stringify({ simulated: true, sample: true, events: rows }, null, 2), 'application/json'); } },
        { label: 'הדפסה / PDF', run: function () { setTimeout(function () { window.print(); }, 0); } }
      ]);
    },
    'export-event': function () {
      var e = $('[data-id="REC-26-084 v2"]');
      download('finai-REC-26-084-v2.json', JSON.stringify({ simulated: true, sample: true, id: e.getAttribute('data-id'), date: e.getAttribute('data-date'), scope: e.getAttribute('data-scope'), text: plain(e) }, null, 2), 'application/json');
    },

    // 08
    'report-tab': function (b) { pick(b, $$('[data-action="report-tab"]')); showReport(); },
    'report-csv': reportCsv,
    'export-report': function () {
      dialog('ייצוא דוח', ['ה-CSV כולל את כל הטבלאות. ההדפסה כוללת את הדוח שמוצג עכשיו. אלה נתוני דוגמה.'], [
        { label: 'CSV', run: reportCsv },
        { label: 'הדפסה / PDF', run: function () { setTimeout(function () { window.print(); }, 0); } }
      ]);
    }
  };

  /* ---------- חיבור ---------- */
  function run(target) {
    var fn = ACTIONS[target.getAttribute('data-action')];
    if (fn) fn(target);
  }
  function start() {
    document.addEventListener('click', function (e) {
      var t = e.target.closest('[data-action]');
      if (t && !t.disabled) run(t);
    });
    // Enter ורווח על רכיבים עם role="button"/"switch" הופכים ללחיצה ב-accessibility.js

    if ($('#allocAmount')) { $('#allocAmount').addEventListener('input', recalc); recalc(); }
    if ($('#price-shot')) $('#price-shot').addEventListener('change', function () {
      var f = this.files[0];
      setText('#price-shot-name', f ? 'נבחר: ' + f.name + ' (נשאר במחשב, לא נשלח)' : 'לחצו לבחירת צילום מסך');
    });
    if ($('#history-search')) { $('#history-search').addEventListener('input', applyFilters); applyFilters(); }
    if ($('#report-range')) {
      if (location.hash === '#detailed') pick($('[data-action="report-tab"][data-value="detailed"]'), $$('[data-action="report-tab"]'));
      $('#report-range').addEventListener('change', showReport);
      showReport();
    }
    if ($('[data-routine]')) loadRoutine();
    if ($('#chat-form')) $('#chat-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var input = $('#chat-input'), text = input.value.trim();
      if (!text) { input.focus(); return; }
      input.value = '';
      chat(text);
    });
    showSimple();
    showFast();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
