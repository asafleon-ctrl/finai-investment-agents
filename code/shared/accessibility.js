/*
 * FinAI – שכבת נגישות משותפת לכל המסכים.
 *
 * מבוסס על תקנות שוויון זכויות לאנשים עם מוגבלות (התאמות נגישות לשירות)
 * ועל ת"י 5568 חלק 1 (אימוץ WCAG 2.0, רמה AA).
 *
 * נטען בכל מסך:
 *   <script src="../shared/accessibility.js" defer></script>
 *
 * מה הקובץ עושה:
 *  1. קישור "דלג לתוכן הראשי" (WCAG 2.4.1).
 *  2. מסגרת מיקוד בולטת לכל רכיב שמקבל מיקוד מהמקלדת (2.4.7).
 *  3. תיקוני ARIA אוטומטיים: הסתרת אייקונים דקורטיביים מקוראי מסך, שמות
 *     נגישים לכפתורים שיש בהם רק אייקון, תוויות לשדות טופס, סימון העמוד
 *     הנוכחי בתפריט, כותרות טבלה ותפעול במקלדת של רכיבים לחיצים (1.1.1, 1.3.1,
 *     2.1.1, 4.1.2).
 *  4. תפריט נגישות: הגדלת תצוגה, ניגודיות גבוהה, גווני אפור, הדגשת קישורים,
 *     גופן קריא, ריווח טקסט ועצירת אנימציות. ההעדפות נשמרות ב-localStorage.
 *  5. קישור להצהרת הנגישות מכל מסך.
 *
 * API:
 *   FinAIA11y.open() / close() / reset()
 *   FinAIA11y.set(name, value)       // name: zoom|contrast|grayscale|links|font|spacing|motion
 */
(function () {
  'use strict';
  if (window.FinAIA11y) return;

  var PREFS_KEY = 'finai.a11y';
  var STATEMENT_FILE = 'accessibility-statement.html';
  /* המסכים יושבים ב-code/screens; הסקריפט ב-code/shared. מחשבים נתיבים יחסית לסקריפט כדי שיעבדו גם מ-code/code.html */
  var SCRIPT_SRC = (document.currentScript && document.currentScript.src) || location.href;
  function screenUrl(file) { try { return new URL('../screens/' + file, SCRIPT_SRC).href; } catch (e) { return file; } }
  var STATEMENT_URL = screenUrl(STATEMENT_FILE);
  var ZOOM_LEVELS = [1, 1.15, 1.3, 1.5];

  /* ---------- מיפוי פריטי התפריט למסכים (PRD §8) ---------- */
  var NAV_TARGETS = {
    'דף הבית': '02-home-v2.html',
    'המלצות': '03-recommendation.html',
    'ביצוע מדומה': '04-simulated-execution.html',
    'החזקות': '05-holdings.html',
    'עוזר אישי': '06-personal-assistant.html',
    'התראות והיסטוריה': '07-notifications-history.html',
    'דוחות': '08-reports.html',
    'היכרות והגדרות': '01-onboarding-settings.html'
  };

  /* שמות בעברית לאייקונים, לכפתורים שאין להם טקסט וגם לא title */
  var ICON_LABELS = {
    notifications: 'התראות', notifications_active: 'התראות', settings: 'הגדרות',
    tune: 'הגדרות מתקדמות', shield: 'בקרת הגנה', close: 'סגירה', menu: 'תפריט',
    search: 'חיפוש', help: 'עזרה', help_outline: 'עזרה', info: 'מידע',
    more_vert: 'אפשרויות נוספות', more_horiz: 'אפשרויות נוספות', refresh: 'רענון',
    download: 'הורדה', file_download: 'הורדה', print: 'הדפסה', send: 'שליחה',
    mic: 'הקלטה קולית', attach_file: 'צירוף קובץ', filter_list: 'סינון',
    sort: 'מיון', expand_more: 'הרחבה', expand_less: 'כיווץ', chevron_left: 'הבא',
    chevron_right: 'הקודם', arrow_back: 'חזרה', arrow_forward: 'קדימה',
    account_circle: 'חשבון משתמש', person: 'פרופיל', logout: 'יציאה',
    dark_mode: 'מצב כהה', light_mode: 'מצב בהיר', edit: 'עריכה', delete: 'מחיקה',
    content_copy: 'העתקה', share: 'שיתוף', visibility: 'הצגה', pause_circle: 'השהיה',
    play_arrow: 'הפעלה', calendar_today: 'לוח שנה', schedule: 'זמן'
  };

  /* ---------- storage ---------- */
  var DEFAULTS = { zoom: 0, contrast: false, grayscale: false, links: false, font: false, spacing: false, motion: false };
  function loadPrefs() {
    var p = {};
    try { p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {}; } catch (e) { p = {}; }
    var out = {};
    for (var k in DEFAULTS) out[k] = (k in p) ? p[k] : DEFAULTS[k];
    return out;
  }
  function savePrefs() {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) { /* ignore */ }
  }
  var prefs = loadPrefs();

  /* ---------- styles ---------- */
  var CSS = [
    /* מיקוד */
    /* אותו צבע כמו a11y.css, עם !important כדי לגבור על focus:outline-none של Tailwind */
    ':focus-visible{outline:2px solid #4edea3 !important;outline-offset:2px !important}',
    '[tabindex="-1"]:focus{outline:none !important}',
    /* דילוג לתוכן – רק למסכים בלי a11y.css (אותו עיצוב) */
    '.finai-skip-js{position:fixed;inset-block-start:8px;inset-inline-start:8px;z-index:10001;padding:10px 16px;border-radius:6px;background:#10b981;color:#00422b;font:600 14px/20px Rubik,system-ui,sans-serif;text-decoration:none;transform:translateY(-200%)}',
    '.finai-skip-js:focus{transform:none}',
    '.finai-sr{position:absolute !important;inline-size:1px !important;block-size:1px !important;overflow:hidden !important;clip:rect(0 0 0 0) !important;white-space:nowrap !important}',
    /* כפתור ותפריט נגישות */
    '.finai-a11y-btn{position:fixed;inset-block-end:16px;inset-inline-start:16px;z-index:10000;inline-size:52px;block-size:52px;border-radius:50%;border:2px solid #dfe2ef;background:#1d4ed8;color:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.45)}',
    '.finai-a11y-btn:hover{background:#1e40af}',
    '.finai-a11y-btn svg{inline-size:30px;block-size:30px;fill:currentColor}',
    '.finai-a11y-panel{position:fixed;inset-block-end:80px;inset-inline-start:16px;z-index:10000;inline-size:min(340px,calc(100vw - 32px));max-block-size:calc(100vh - 110px);overflow-y:auto;background:#181b25;color:#dfe2ef;border:1px solid #3c4a42;border-radius:14px;box-shadow:0 18px 40px rgba(0,0,0,.55);padding:16px;font:400 14px/1.5 Rubik,system-ui,sans-serif;direction:rtl}',
    '.finai-a11y-panel[hidden]{display:none}',
    '.finai-a11y-head{display:flex;align-items:center;justify-content:space-between;margin-block-end:12px}',
    '.finai-a11y-head h2{margin:0;font-size:17px;font-weight:700}',
    '.finai-a11y-x{background:none;border:1px solid #3c4a42;color:#dfe2ef;border-radius:8px;inline-size:34px;block-size:34px;cursor:pointer;font-size:20px;line-height:1}',
    '.finai-a11y-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}',
    '.finai-a11y-opt{display:flex;flex-direction:column;align-items:center;gap:4px;padding:10px 6px;min-block-size:64px;border-radius:10px;border:1px solid #3c4a42;background:#1c1f29;color:#dfe2ef;font:500 13px/1.3 Rubik,system-ui,sans-serif;cursor:pointer;text-align:center}',
    '.finai-a11y-opt:hover{background:#262a34}',
    '.finai-a11y-opt[aria-pressed="true"]{border-color:#4edea3;background:rgba(78,222,163,.14);color:#fff}',
    '.finai-a11y-opt .ic{font-size:20px;line-height:1}',
    '.finai-a11y-zoom{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px;border:1px solid #3c4a42;border-radius:10px;background:#1c1f29}',
    '.finai-a11y-zoom button{inline-size:40px;block-size:40px;border-radius:8px;border:1px solid #3c4a42;background:#262a34;color:#fff;font:700 18px/1 Rubik,sans-serif;cursor:pointer}',
    '.finai-a11y-zoom button:disabled{opacity:.4;cursor:not-allowed}',
    '.finai-a11y-zoom output{font-variant-numeric:tabular-nums;font-weight:700;min-inline-size:56px;text-align:center}',
    '.finai-a11y-foot{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-block-start:12px;padding-block-start:12px;border-block-start:1px solid #3c4a42}',
    '.finai-a11y-foot a{color:#4edea3;font-weight:600}',
    '.finai-a11y-reset{background:none;border:1px solid #3c4a42;color:#dfe2ef;border-radius:8px;padding:6px 12px;cursor:pointer;font:500 13px Rubik,sans-serif}',
    '.finai-a11y-footer{margin-block-start:32px;padding-block:16px;border-block-start:1px solid #3c4a42;color:#bbcabf;font:400 13px/1.6 Rubik,system-ui,sans-serif;text-align:center}',
    '.finai-a11y-footer a{color:#4edea3;font-weight:600;text-decoration:underline}',
    /* מצבי תצוגה (מחלקות על <html>) */
    'html.a11y-links a,html.a11y-links [role="link"]{text-decoration:underline !important;text-underline-offset:3px}',
    'html.a11y-links a,html.a11y-links button,html.a11y-links [role="button"]{outline:2px dashed #ffb95f;outline-offset:1px}',
    'html.a11y-font body,html.a11y-font body *:not(.material-symbols-outlined):not(.finai-ms){font-family:Arial,"Segoe UI",system-ui,sans-serif !important}',
    'html.a11y-spacing body *{line-height:1.8 !important;letter-spacing:.06em !important;word-spacing:.16em !important}',
    'html.a11y-spacing body p{margin-block-end:1.5em}',
    'html.a11y-motion *,html.a11y-motion *::before,html.a11y-motion *::after{animation:none !important;transition:none !important;scroll-behavior:auto !important}',
    '@media (prefers-reduced-motion: reduce){*,*::before,*::after{animation-duration:.01ms !important;animation-iteration-count:1 !important;transition-duration:.01ms !important;scroll-behavior:auto !important}}'
  ].join('\n');

  function injectStyles() {
    if (document.getElementById('finai-a11y-css')) return;
    var s = document.createElement('style');
    s.id = 'finai-a11y-css';
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  /* ---------- החלת העדפות ---------- */
  function applyPrefs() {
    var root = document.documentElement;
    var z = ZOOM_LEVELS[prefs.zoom] || 1;
    root.style.zoom = z === 1 ? '' : String(z);
    var filters = [];
    if (prefs.contrast) filters.push('contrast(1.35) brightness(1.08)');
    if (prefs.grayscale) filters.push('grayscale(1)');
    /* filter על <html> לא יוצר containing block לרכיבי position:fixed */
    root.style.filter = filters.join(' ');
    root.classList.toggle('a11y-links', !!prefs.links);
    root.classList.toggle('a11y-font', !!prefs.font);
    root.classList.toggle('a11y-spacing', !!prefs.spacing);
    root.classList.toggle('a11y-motion', !!prefs.motion);
    syncPanel();
  }

  /* ---------- תיקוני ARIA ---------- */
  function iconName(el) {
    var ic = el.querySelector('.material-symbols-outlined,[data-icon]');
    if (!ic) return '';
    return (ic.getAttribute('data-icon') || ic.textContent || '').trim();
  }
  function visibleText(el) {
    var clone = el.cloneNode(true);
    var hidden = clone.querySelectorAll('[aria-hidden="true"],.material-symbols-outlined,.finai-ms');
    for (var i = 0; i < hidden.length; i++) hidden[i].remove();
    return (clone.textContent || '').replace(/\s+/g, ' ').trim();
  }
  function currentFile() {
    var parts = location.pathname.split('/');
    return decodeURIComponent(parts[parts.length - 1] || '');
  }

  function enhance(root) {
    root = root || document;
    var i, el;

    /* אייקונים דקורטיביים */
    var icons = root.querySelectorAll('.material-symbols-outlined:not([aria-hidden]),[data-icon]:not([aria-hidden])');
    for (i = 0; i < icons.length; i++) icons[i].setAttribute('aria-hidden', 'true');

    /* תמונות ללא alt: data-alt כתיאור, אחרת דקורטיבית */
    var imgs = root.querySelectorAll('img:not([alt])');
    for (i = 0; i < imgs.length; i++) {
      var d = imgs[i].getAttribute('data-alt');
      imgs[i].setAttribute('alt', d ? 'תמונת פרופיל' : '');
    }

    /* כפתורים וקישורים בלי שם נגיש */
    var ctrls = root.querySelectorAll('button,a,[role="button"]');
    for (i = 0; i < ctrls.length; i++) {
      el = ctrls[i];
      if (el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby')) continue;
      if (visibleText(el)) continue;
      var name = el.getAttribute('title') || ICON_LABELS[iconName(el)] || '';
      if (name) el.setAttribute('aria-label', name);
    }

    /* שדות טופס בלי תווית */
    var fields = root.querySelectorAll('input:not([type="hidden"]),select,textarea');
    for (i = 0; i < fields.length; i++) {
      el = fields[i];
      if (el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby')) continue;
      if (el.closest('label')) continue;
      if (el.id && document.querySelector('label[for="' + el.id + '"]')) continue;
      var lbl = el.getAttribute('placeholder') || el.getAttribute('title');
      if (!lbl) {
        /* תווית שכנה: <label> שאינו משויך ומופיע לפני השדה באותו מכל */
        var prev = el.parentElement && el.parentElement.querySelector('label:not([for])');
        if (prev && !prev.contains(el)) lbl = visibleText(prev).replace(/:$/, '');
      }
      if (lbl) el.setAttribute('aria-label', lbl);
    }

    /* רכיבים לחיצים שאינם כפתורים – תפעול מהמקלדת */
    var clickables = root.querySelectorAll('div.cursor-pointer,span.cursor-pointer,li.cursor-pointer,tr.cursor-pointer');
    for (i = 0; i < clickables.length; i++) {
      el = clickables[i];
      if (el.parentElement && el.parentElement.closest('a,button,label,[role="button"],[role="switch"]')) continue;
      if (!el.hasAttribute('role')) el.setAttribute('role', 'button');
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '0');
      if (!el.hasAttribute('aria-label') && !visibleText(el) && el.title) el.setAttribute('aria-label', el.title);
    }

    /* כותרות טבלה */
    var ths = root.querySelectorAll('thead th:not([scope])');
    for (i = 0; i < ths.length; i++) ths[i].setAttribute('scope', 'col');

    /* ניווט: שם לאזור, קישורים אמיתיים, סימון עמוד נוכחי */
    var navs = root.querySelectorAll('nav:not([aria-label]):not([aria-labelledby])');
    for (i = 0; i < navs.length; i++) {
      var isCrumb = /›|chevron_left|chevron_right/.test(navs[i].textContent) && navs[i].closest('main');
      navs[i].setAttribute('aria-label', isCrumb ? 'נתיב ניווט' : (navs[i].closest('aside') ? 'תפריט ניווט ראשי' : 'ניווט'));
    }
    var here = currentFile();
    var links = root.querySelectorAll('nav a');
    for (i = 0; i < links.length; i++) {
      el = links[i];
      var txt = visibleText(el);
      var target = NAV_TARGETS[txt.replace(/\s*\d+$/, '')]; /* בלי מונה התראות בסוף */
      if (target && (el.getAttribute('href') === '#' || !el.getAttribute('href'))) el.setAttribute('href', screenUrl(target));
      if (target && target === here) el.setAttribute('aria-current', 'page');
    }
  }

  function onKeyActivate(e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var el = e.target;
    if (!el || !el.getAttribute) return;
    var role = el.getAttribute('role');
    if ((role === 'button' || role === 'switch') && !/^(BUTTON|A|INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) {
      e.preventDefault();
      el.click();
    }
  }
  function onSwitchClick(e) {
    var el = e.target.closest && e.target.closest('[role="switch"]');
    if (el && !/^(BUTTON|INPUT)$/.test(el.tagName)) {
      el.setAttribute('aria-checked', String(el.getAttribute('aria-checked') !== 'true'));
    }
  }

  /* ---------- מבנה: דילוג לתוכן ו-footer ---------- */
  function setupLandmarks() {
    var main = document.querySelector('main');
    if (main) {
      if (!main.id) main.id = 'main-content';
      if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
      /* רוב המסכים כבר כוללים קישור דילוג סטטי (a11y.css); מוסיפים רק אם חסר */
      var skip = document.querySelector('.finai-skip');
      if (!skip) {
        skip = document.createElement('a');
        skip.className = 'finai-skip finai-skip-js';
        skip.href = '#' + main.id;
        skip.textContent = 'דילוג לתוכן הראשי';
        document.body.insertBefore(skip, document.body.firstChild);
      }
      skip.addEventListener('click', function (e) {
        e.preventDefault();
        main.focus();
        main.scrollIntoView();
      });

      if (!main.querySelector('.finai-a11y-footer') && currentFile() !== STATEMENT_FILE) {
        var f = document.createElement('footer');
        f.className = 'finai-a11y-footer';
        f.innerHTML = 'האתר מונגש לפי ת"י 5568 (WCAG 2.0, רמה AA). ' +
          '<a href="' + STATEMENT_URL + '">הצהרת נגישות</a> · ' +
          'אפשר לפתוח את תפריט הנגישות בכפתור בפינת המסך.';
        main.appendChild(f);
      }
    }
  }

  /* ---------- תפריט נגישות ---------- */
  var btn, panel, zoomOut;
  var OPTIONS = [
    { key: 'contrast', ic: '◐', label: 'ניגודיות גבוהה' },
    { key: 'grayscale', ic: '▦', label: 'גווני אפור' },
    { key: 'links', ic: '🔗', label: 'הדגשת קישורים וכפתורים' },
    { key: 'font', ic: 'א', label: 'גופן קריא' },
    { key: 'spacing', ic: '↕', label: 'ריווח טקסט' },
    { key: 'motion', ic: '⏸', label: 'עצירת אנימציות' }
  ];

  function buildPanel() {
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'finai-a11y-btn';
    btn.setAttribute('aria-label', 'תפריט נגישות');
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', 'finai-a11y-panel');
    btn.title = 'תפריט נגישות';
    btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 2a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm8 6.5-5.5 1V13l2 8.2a1 1 0 0 1-1.94.48L12.9 15h-1.8l-1.66 6.68a1 1 0 0 1-1.94-.48L9.5 13V9.5L4 8.5a1 1 0 0 1 .36-1.97L9.9 7.5h4.2l5.54-.97A1 1 0 0 1 20 8.5z"/></svg>';

    panel = document.createElement('div');
    panel.id = 'finai-a11y-panel';
    panel.className = 'finai-a11y-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-labelledby', 'finai-a11y-title');
    panel.hidden = true;

    var opts = '';
    for (var i = 0; i < OPTIONS.length; i++) {
      opts += '<button type="button" class="finai-a11y-opt" data-key="' + OPTIONS[i].key + '" aria-pressed="false">' +
        '<span class="ic" aria-hidden="true">' + OPTIONS[i].ic + '</span>' + OPTIONS[i].label + '</button>';
    }
    panel.innerHTML =
      '<div class="finai-a11y-head"><h2 id="finai-a11y-title">התאמות נגישות</h2>' +
      '<button type="button" class="finai-a11y-x" data-act="close" aria-label="סגירת תפריט הנגישות">×</button></div>' +
      '<div class="finai-a11y-grid">' +
        '<div class="finai-a11y-zoom" role="group" aria-label="גודל תצוגה">' +
          '<button type="button" data-act="zoom-out" aria-label="הקטנת תצוגה">−</button>' +
          '<span>גודל תצוגה <output id="finai-a11y-zoom" aria-live="polite">100%</output></span>' +
          '<button type="button" data-act="zoom-in" aria-label="הגדלת תצוגה">+</button>' +
        '</div>' + opts +
      '</div>' +
      '<div class="finai-a11y-foot">' +
        '<a href="' + STATEMENT_URL + '">הצהרת נגישות</a>' +
        '<button type="button" class="finai-a11y-reset" data-act="reset">איפוס הגדרות</button>' +
      '</div>';

    document.body.appendChild(panel);
    document.body.appendChild(btn);
    zoomOut = panel.querySelector('#finai-a11y-zoom');

    btn.addEventListener('click', function () { panel.hidden ? open() : close(); });
    panel.addEventListener('click', function (e) {
      var t = e.target.closest('button');
      if (!t) return;
      var act = t.getAttribute('data-act');
      var key = t.getAttribute('data-key');
      if (act === 'close') close();
      else if (act === 'reset') reset();
      else if (act === 'zoom-in') set('zoom', Math.min(prefs.zoom + 1, ZOOM_LEVELS.length - 1));
      else if (act === 'zoom-out') set('zoom', Math.max(prefs.zoom - 1, 0));
      else if (key) set(key, !prefs[key]);
    });
    panel.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
    });
    document.addEventListener('click', function (e) {
      if (!panel.hidden && !panel.contains(e.target) && !btn.contains(e.target)) close(false);
    });
  }

  function syncPanel() {
    if (!panel) return;
    var bs = panel.querySelectorAll('.finai-a11y-opt');
    for (var i = 0; i < bs.length; i++) {
      bs[i].setAttribute('aria-pressed', String(!!prefs[bs[i].getAttribute('data-key')]));
    }
    zoomOut.textContent = Math.round((ZOOM_LEVELS[prefs.zoom] || 1) * 100) + '%';
    panel.querySelector('[data-act="zoom-out"]').disabled = prefs.zoom <= 0;
    panel.querySelector('[data-act="zoom-in"]').disabled = prefs.zoom >= ZOOM_LEVELS.length - 1;
  }

  function open() {
    panel.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    var first = panel.querySelector('.finai-a11y-x');
    if (first) first.focus();
  }
  function close(returnFocus) {
    panel.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    if (returnFocus !== false) btn.focus();
  }
  function set(name, value) {
    if (!(name in DEFAULTS)) return;
    prefs[name] = value;
    savePrefs();
    applyPrefs();
  }
  function reset() {
    for (var k in DEFAULTS) prefs[k] = DEFAULTS[k];
    savePrefs();
    applyPrefs();
  }

  /* ---------- init ---------- */
  function init() {
    injectStyles();
    setupLandmarks();
    enhance(document);
    buildPanel();
    applyPrefs();
    document.addEventListener('keydown', onKeyActivate);
    document.addEventListener('click', onSwitchClick);

    /* תוכן שנוסף אחר כך (למשל התראות) */
    var pending = false;
    new MutationObserver(function () {
      if (pending) return;
      pending = true;
      setTimeout(function () { pending = false; enhance(document); }, 150);
    }).observe(document.body, { childList: true, subtree: true });
  }

  /* מחילים העדפות תצוגה מיד, עוד לפני בניית התפריט, כדי למנוע הבהוב */
  applyPrefs();

  window.FinAIA11y = { open: function () { open(); }, close: function () { close(); }, reset: reset, set: set };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
