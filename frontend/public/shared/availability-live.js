/*
 * FinAI – הזמינות והחלון המהיר, מ-/api/availability ואל /api/availability.
 *
 * המצב נשמר בשרת. כאן טוענים אותו, מציגים אותו ושולחים שינויים; הכפתורים עצמם ב-screen-actions.js.
 * החלון המהיר נסגר לבד: השרת מפסיק להחזיר אותו כשעבר זמנו, וכאן טיימר מעדכן מסך פתוח.
 * אם הטעינה נכשלת, המצב ״לא ידוע״ ולא ״זמין״.
 */
(function () {
  'use strict';

  var state = null;       // התשובה האחרונה של השרת, או null כשלא ידוע
  var loads = 0;          // תשובה של טעינה ישנה לא דורסת טעינה חדשה
  var loading = Promise.resolve(null);
  var fastTimer;
  var fastEnded = [];

  function $$(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }
  function setText(sel, text) { $$(sel).forEach(function (e) { e.textContent = text; }); }

  function time(iso) {
    var day = new Intl.DateTimeFormat('he-IL', { day: '2-digit', month: '2-digit', timeZone: 'Asia/Jerusalem' });
    var clock = new Intl.DateTimeFormat('he-IL', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' }).format(new Date(iso));
    var date = day.format(new Date(iso));
    return date === day.format(new Date()) ? clock : clock + ' ב-' + date;
  }

  function detail() {
    if (!state) return 'לא ניתן לדעת כרגע מה נשמר.';
    if (!state.available) {
      var until = state.unavailableUntil;
      var when = !until ? '' : Date.parse(until) > Date.parse(state.now) ? 'עד ' + time(until) + '. ' : 'ההיעדרות המתוכננת הסתיימה. ';
      return when + 'הצעות חדשות ימתינו עד ללחיצה על ״חזרתי״.';
    }
    return state.fastUntil ? 'חלון מהיר פעיל עד ' + time(state.fastUntil) : 'חלון תגובה נוכחי: עד 60 דק׳';
  }

  function render() {
    var word = !state ? 'לא ידוע' : state.available ? 'זמין כעת' : 'לא זמין';
    setText('[data-avail="title"]', !state ? 'הזמינות לא ידועה' : 'משתמש ' + word);
    setText('[data-avail="heading"]', 'סטטוס נוכחי: ' + word);
    setText('[data-avail="detail"]', detail());
    var fast = state && state.fastUntil;
    $$('[data-action="fast-toggle"]').forEach(function (s) { s.setAttribute('aria-checked', String(Boolean(fast))); });
    setText('[data-fast-label]', !state ? 'לא ידוע' : fast ? 'פעיל עד ' + time(fast) : 'כבוי כעת');
    if (!fast) $$('[data-action="fast-duration"]').forEach(function (b) { b.setAttribute('aria-pressed', 'false'); });
  }

  function apply(next) {
    state = next;
    // ההתראות בדפדפן לא קופצות כשלא זמינים. כשהמצב לא ידוע נשארים עם הידוע האחרון.
    if (state && window.FinAIAlerts) window.FinAIAlerts.setAvailability(state.available);
    render();
    clearTimeout(fastTimer);
    if (!state || !state.fastUntil) return;
    // לפי שעון השרת, כדי ששעון מחשב שגוי לא יסגור את החלון מוקדם או מאוחר.
    fastTimer = setTimeout(function () {
      state.fastUntil = null;
      render();
      fastEnded.forEach(function (fn) { fn(); });
    }, Math.max(0, Date.parse(state.fastUntil) - Date.parse(state.now)) + 50);
  }

  function load() {
    var mine = ++loads;
    loading = window.FinAIData.get('availability').then(function (data) {
      if (mine === loads) apply(data);
      return state;
    }, function (err) {
      console.error('[FinAI] availability failed:', err);
      if (mine === loads) apply(null);
      return state;
    });
    return loading;
  }

  /** שומר, ואז מחזיר את מה שנשמר באמת. בסירוב של השרת ההבטחה נכשלת. */
  function save(path, body) {
    return window.FinAIData.post(path, body).then(load, function (err) {
      return load().then(function () { throw err; });
    });
  }

  window.FinAIAvailability = {
    time: time,
    away: function (body) { return save('availability', { available: false, minutes: body.minutes || null, until: body.until || null }); },
    back: function () { return save('availability', { available: true }); },
    fast: function (minutes) { return save('availability/fast-window', { minutes: minutes }); },
    /** כיבוי אם החלון פעיל, הפעלה אם לא. ממתין לטעינה כדי לא להחליט לפי מצב לא ידוע. */
    toggleFast: function (minutes) {
      return loading.then(function (s) { return window.FinAIAvailability.fast(s && s.fastUntil ? null : minutes); });
    },
    onFastEnd: function (fn) { fastEnded.push(fn); }
  };

  document.addEventListener('DOMContentLoaded', function () {
    setText('[data-avail="title"]', 'בודק זמינות…');
    setText('[data-avail="heading"]', 'סטטוס נוכחי: בבדיקה');
    setText('[data-avail="detail"]', '');
    load();
    // טאב שחזר לפוקוס: ייתכן ששונה במקום אחר, או שהטיימר התעכב.
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') load(); });
  });
})();
