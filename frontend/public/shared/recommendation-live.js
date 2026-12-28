/*
 * FinAI – מסך 03 המלצות: תוצאת ההרצה האחרונה של ארבעת הסוכנים, מ-/api/agents.
 * אם הטעינה נכשלת לא מוצגים מספרים. כל טקסט שהגיע מהסוכנים או מאתרים עובר esc לפני ההצגה.
 * אישור או דחייה נשמרים בשרת. אישור לעולם לא מבצע עסקה.
 */
(function () {
  'use strict';

  var ACTION = { buy: 'לקנות', hold: 'להחזיק', reduce: 'להקטין החזקה', sell: 'למכור' };
  var ERRORS = {
    not_operator: 'החשבון הזה לא מורשה להפעיל את הסוכנים, כי כל הרצה עולה כסף.',
    already_running: 'הסוכנים כבר עובדים כרגע.',
    daily_limit: 'הגעתם למגבלה של 5 הרצות ב-24 שעות. אפשר לנסות שוב מאוחר יותר.',
    user_unavailable: 'הזמינות מוגדרת כ״לא זמין״, ולכן לא מחפשים המלצות חדשות.',
    agents_off: 'הסוכנים לא מחוברים בסביבה הזו.',
    window_closed: 'חלון התגובה הסתיים, ולכן התשובה לא נשמרה.',
    already_decided: 'כבר נשמרה תשובה להמלצה הזו.',
    nothing_to_decide: 'ההמלצה הזו לא מחכה להחלטה.'
  };
  var RUN_ERRORS = {
    timeout: 'אחד הסוכנים לא ענה בזמן.',
    interrupted: 'השרת הופסק באמצע ההרצה.',
    openai_401_invalid_api_key: 'המפתח של OpenAI לא תקין.',
    openai_429_insufficient_quota: 'נגמר הקרדיט ב-OpenAI.'
  };
  var D, f, esc, timer, busy = false, shown = null;

  function $(id) { return document.getElementById(id); }
  function setText(id, text) { $(id).textContent = text; }
  function show(id, on) { $(id).hidden = !on; }
  function safeUrl(u) { return /^https:\/\//.test(u || '') ? u : null; }
  function li(html) { return '<li>' + html + '</li>'; }
  function line(label, value) { return value ? li('<strong style="display:inline">' + label + ':</strong> ' + esc(value)) : ''; }
  function lines(label, values) { return values && values.length ? line(label, values.join(' · ')) : ''; }

  function finding(x) {
    var url = safeUrl(x.source_url);
    var source = url ? ' <a class="src" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(x.source_title || 'למקור') + '</a>' +
      ' <span class="q">' + (x.published_on ? 'פורסם ' + f.date(x.published_on) : 'תאריך פרסום לא ידוע') + '</span>'
      : x.kind === 'שמועה' ? ' <span class="q">בלי מקור מאומת</span>' : '';
    return li('<span class="kind">' + esc(x.kind) + '</span><strong style="display:inline">' + esc(x.topic) + ':</strong> ' + esc(x.content) + ' <span class="q">השפעה ' + esc(x.effect) + '.</span>' + source);
  }

  function group(letter, question, name, items) {
    return '<details><summary><span class="glyph" aria-hidden="true">' + letter + '</span><span><strong>' + question + '</strong><span class="q">סוכן ' + letter + ' – ' + name + '</span></span></summary><ul>' + items + '</ul></details>';
  }

  function research(findings, agent, view) {
    view = view || {};
    return line('סיכום', view.summary) + findings.filter(function (x) { return x.agent === agent; }).map(finding).join('') +
      line('הזדמנות', view.opportunity) + line('סיכון', view.risk) + line('משמעות המחיר', view.price_meaning) + line('עדיין לא ידוע', view.unknown);
  }

  function state(r) {
    if (r.agent_d_decision !== 'להמליץ') return 'none';
    if (r.user_status === 'אושר') return 'approved';
    if (r.user_status === 'נדחה') return 'rejected';
    return r.user_status === 'ממתין' && Date.parse(r.response_window_ends) > Date.now() ? 'open' : 'closed';
  }

  function renderResult(latest, stock) {
    var r = latest.recommendation, d = latest.details || {}, m = d.market || {}, s = state(r);
    var name = esc(stock.name) + ' (' + esc(stock.ticker) + ')';
    var titles = {
      'להמליץ': (ACTION[r.action] || '') + ' ' + name + (r.proposed_amount_ils ? ' בסכום של ' + f.ils(Number(r.proposed_amount_ils)) : ''),
      'להמשיך לעקוב': 'להמשיך לעקוב אחרי ' + name + ', בלי עסקה כרגע',
      'לפסול': 'לא להשקיע ב-' + name + ' כרגע'
    };
    $('rec-title').innerHTML = titles[r.agent_d_decision] || name;
    setText('rec-tag', { open: 'אפשר להגיב עד ' + f.dateTime(r.response_window_ends), approved: 'אושרה', rejected: 'נדחתה', closed: 'חלון התגובה הסתיים', none: 'לא נדרשת החלטה' }[s]);
    setText('rec-stamp', 'גרסה ' + r.version + ' · נוצרה ' + f.dateTime(r.created_at) + ' · טווח קצר · מניה בבורסת NASDAQ');

    var price = m.price ? f.usd2(m.price.close) + ' · מחיר סגירה מ-' + f.date(m.price.closeDate) + ' · ' + esc(m.price.source) : 'לא ידוע. אין מקור מחירים מעודכן.';
    var fx = m.fx ? '₪' + Number(m.fx.rate).toFixed(3) + ' · ' + f.dateTime(m.fx.asOf) + ' · ' + esc(m.fx.source) : 'לא ידוע';
    var box = function (title, text) { return text ? '<div class="box"><h4>' + title + '</h4><p>' + text + '</p></div>' : ''; };
    $('rec-explain').innerHTML = box('למה זו ההחלטה?', esc(r.rationale)) + box('מה עלול להשתבש?', esc(r.main_risk)) + box('מה ישנה את ההחלטה?', esc(r.change_conditions)) +
      box('מחיר המניה', price) + box('שער הדולר', fx) + box('לכמה זמן?', esc(r.holding_period)) + box('כמה זה בטוח?', esc(r.uncertainty)) +
      (r.proposed_quantity ? box('כמות מוצעת', Number(r.proposed_quantity) + ' מניות') : '');

    var c = d.c || {}, dd = d.d || {};
    $('rec-agents').innerHTML = group('א׳', 'מה קורה בשוק?', 'מחקר וניתוח שוק', research(latest.findings, 'א׳', d.a)) +
      group('ב׳', 'מה קורה בעולם?', 'מודיעין וחדשות', research(latest.findings, 'ב׳', d.b)) +
      group('ג׳', 'האם זה מתאים לך?', 'התאמה אישית', line('סיכום', c.summary) + lines('מתאים', c.fits) + lines('מגביל', c.conflicts) + lines('חסר מידע', c.missing_information)) +
      group('ד׳', 'מה כדאי לעשות?', 'ניהול והחלטה', line('ההחלטה', r.agent_d_decision) + line('מחלוקות', dd.disagreements) +
        (dd.decision && dd.decision !== r.agent_d_decision ? line('הסוכן הציע', dd.decision + ', אבל בדיקות המערכת חסמו את זה') : '') + lines('מה חסר כדי להמליץ', dd.rule_reasons));
    setText('rec-cost', d.usage ? 'עלות משוערת של ההרצה: ' + f.usd2(d.usage.estimatedUsd) + ' · ' + d.usage.searches + ' חיפושים · מודל ' + d.model : '');

    show('rec-actions', s === 'open' && shown.operator);
    show('rec-next', s === 'approved');
    show('rec-policy', !d.policy_approved && r.action === 'buy');
    setText('rec-result', { open: '', approved: 'האישור נשמר. עדיין לא נקנה כלום.', rejected: 'הדחייה נשמרה' + (r.rejection_reason ? ' (' + r.rejection_reason + ')' : '') + '. לא בוצעה עסקה.', closed: 'לא נשמרה תשובה בזמן, ולכן לא קורה כלום. אפשר להפעיל את הסוכנים שוב.', none: 'גם להשאיר את הכסף במזומן היא החלטה תקינה.' }[s]);
    var badge = document.querySelector('.fs-badge');
    if (badge) badge.textContent = s === 'open' ? '1' : '';
    setText('rec-heading', s === 'open' ? 'יש הצעה אחת שמחכה להחלטה שלך' : 'אין הצעות שמחכות להחלטה שלך');
  }

  function render(data) {
    shown = data;
    var running = data.current && data.current.status === 'running', failed = data.current && data.current.status === 'failed';
    show('rec-content', true);
    show('rec-retry', false);
    show('rec-run', data.enabled && data.operator);
    $('rec-run').disabled = Boolean(running);
    setText('rec-status', running ? 'הסוכנים עובדים עכשיו. זה לוקח בדרך כלל עד דקה, והמסך יתעדכן לבד.'
      : failed ? 'ההרצה האחרונה נכשלה. ' + (RUN_ERRORS[data.current.error] || 'אירעה תקלה.') + ' לא נוצרה ממנה המלצה.'
      : !data.enabled ? ERRORS.agents_off : !data.operator ? ERRORS.not_operator
      : data.latest ? 'ההרצה האחרונה הסתיימה ' + f.dateTime(data.latest.finishedAt) + '.' : 'הסוכנים עוד לא הופעלו.');
    show('rec-no-price', data.enabled && !data.hasPrices);
    var has = Boolean(data.latest && data.latest.recommendation);
    show('rec-card', has);
    show('rec-empty', !has);
    if (has) renderResult(data.latest, data.stock); else setText('rec-heading', 'אין הצעות שמחכות להחלטה שלך');
    clearTimeout(timer);
    if (running) timer = setTimeout(load, 5000);
  }

  function renderMoney(d) {
    var total = d.units.filter(function (u) { return u.scope === 'total'; })[0];
    if (!total) return;
    var known = total.value != null;
    setText('rec-total', known ? f.ils(total.value) : 'לא ניתן להערכה');
    setText('rec-pnl', known ? f.signedIls(total.value - total.capital) + ' מאז ההתחלה, מתוך ' + f.ils(total.capital) : 'חסר מחיר או שער: ' + total.missing.join(', '));
    setText('rec-invested', known ? f.ils(total.positions) : 'לא ניתן להערכה');
    setText('rec-cash', f.ils(total.cash));
    setText('rec-money-stamp', 'כסף מדומה. מחירי סגירה (Alpha Vantage) מ-' + (d.pricesAsOf ? f.dateTime(d.pricesAsOf) : 'תאריך לא ידוע') +
      (d.fx ? ', שער בנק ישראל מ-' + f.dateTime(d.fx.as_of) : ', אין שער דולר') + (total.stale ? '. הנתונים אינם עדכניים.' : '.'));
    show('rec-money', true);
  }

  function load() {
    return D.get('agents').then(render).catch(function (err) {
      console.error('[FinAI] agents failed:', err);
      clearTimeout(timer);
      show('rec-content', false);
      show('rec-retry', true);
      setText('rec-heading', 'המלצות');
      setText('rec-status', 'לא ניתן לטעון את ההמלצות כרגע. לא מוצגים נתונים עד שהטעינה תצליח.');
    });
  }

  /** שולח פעולה אחת בכל פעם, ומציג את הסיבה אם השרת סירב. */
  function act(path, body, resultId) {
    if (busy) return Promise.resolve();
    busy = true;
    return D.post(path, body).then(load, function (err) {
      return load().then(function () { setText(resultId, ERRORS[err.code] || 'הפעולה לא הצליחה ולא נשמר דבר. אפשר לנסות שוב.'); });
    }).then(function () { busy = false; });
  }

  function answer(value) {
    var reject = value === 'נדחה';
    var id = shown.latest.recommendation.id;
    act('recommendations/answer', {
      id: id, answer: value,
      reason: reject ? $('rec-reason').value || null : null, note: reject ? $('rec-note').value.trim() || null : null
    }, 'rec-result').then(function () {
      // אישור שנשמר עובר ישר למסך הקנייה. הקנייה עצמה היא לחיצה נפרדת שם.
      var r = shown && shown.latest && shown.latest.recommendation;
      if (!reject && r && r.id === id && r.user_status === 'אושר' && window.location) window.location.href = '04-simulated-execution.html#buy-' + id;
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    D = window.FinAIData; f = D.fmt; esc = D.esc;
    $('rec-run').addEventListener('click', function () { act('agents', {}, 'rec-status'); });
    $('rec-retry').addEventListener('click', load);
    $('rec-approve').addEventListener('click', function () { answer('אושר'); });
    $('rec-reject').addEventListener('click', function () { answer('נדחה'); });
    load();
    D.get('home').then(renderMoney).catch(function (err) { console.error('[FinAI] home data failed:', err); });
  });
})();
