/*
 * FinAI – מרכז ההתראות, מ-/api/notifications ואל /api/notifications/opened.
 *
 * השליחה, הפתיחה והביצוע נשמרים בשרת. כאן מעדכנים את מספר ההתראות שלא נפתחו על הפעמון, מקפיצים התראה
 * להמלצה שעדיין ממתינה (פעם אחת בדפדפן), ובמסך 07 מציגים את הרשימה. פתיחה מובילה למסך ההמלצה, לא לביצוע.
 */
(function () {
  'use strict';

  var SHOWN_KEY = 'finai.alerts.shown';
  var RECOMMENDATION_URL = '03-recommendation.html';
  var SCOPE = { short: 'טווח קצר', medium: 'טווח בינוני' };
  var loads = 0;   // תשובה של טעינה ישנה לא דורסת טעינה חדשה

  function $(id) { return document.getElementById(id); }
  function setText(id, text) { var e = $(id); if (e) e.textContent = text; }

  /** לא נפתחה, לא בוצעה ולא נדחתה. */
  function unread(n) { return !n.openedAt && !n.executedAt && !(n.recommendation && n.recommendation.answer === 'נדחה'); }

  function popUp(data) {
    var alerts = window.FinAIAlerts;
    if (!alerts || !data.available || !alerts.deliverable()) return;
    var shown;
    try { shown = JSON.parse(localStorage.getItem(SHOWN_KEY)) || []; } catch (e) { shown = []; }
    data.notifications.forEach(function (n) {
      var r = n.recommendation;
      if (!r || !r.open || !r.amount || n.openedAt || shown.indexOf(n.id) !== -1) return;
      // בלי אפשרות לזכור שהוצגה, לא מקפיצים: אחרת תקפוץ שוב בכל מסך.
      try { localStorage.setItem(SHOWN_KEY, JSON.stringify(shown.concat(n.id).slice(-50))); } catch (e) { return; }
      shown.push(n.id);
      alerts.notifyNewOpportunity({
        id: 'REC-' + r.id, notificationId: n.id, recommendationId: r.id, action: r.action, version: r.version,
        symbol: r.ticker, name: r.name, exchange: r.exchange, scope: r.scope, amount: r.amount, createdAt: n.sentAt
      });
    });
  }

  /* ---------- הרשימה (מסך 07) ---------- */
  function state(n) {
    var r = n.recommendation;
    if (n.executedAt) return { text: 'בוצעה', tone: 'text-primary' };
    if (!r) return { text: 'עדכון מערכת', tone: 'text-secondary' };
    if (r.answer === 'נדחה') return { text: 'נדחתה', tone: 'text-on-surface-variant' };
    if (r.open) return { text: 'ממתינה לתשובה', tone: 'text-tertiary' };
    if (r.answer === 'אושר') return { text: 'אושרה, לא בוצעה', tone: 'text-tertiary' };
    return { text: 'חלון התגובה הסתיים, לא בוצעה', tone: 'text-on-surface-variant' };
  }

  function point(label, at) {
    var D = window.FinAIData;
    return '<div class="flex items-center gap-2 ' + (at ? 'text-primary' : 'text-on-surface-variant') + '">' +
      '<span aria-hidden="true" class="w-2 h-2 rounded-full ' + (at ? 'bg-primary' : 'border border-outline') + '"></span>' +
      '<span>' + label + ': <span class="font-tabular">' + (at ? D.esc(D.fmt.dateTime(at)) : '—') + '</span></span></div>';
  }

  function card(n) {
    var D = window.FinAIData, r = n.recommendation, s = state(n);
    return '<li class="flex flex-col justify-between gap-space-xs bg-surface-container-low rounded-lg p-space-md border ' +
        (unread(n) ? 'border-primary' : 'border-outline-variant') + '">' +
      '<div class="flex flex-col gap-space-xs">' +
        '<span class="text-label-sm font-bold ' + s.tone + '">' + s.text + '</span>' +
        '<h3 class="text-title font-title font-bold text-on-surface">' + D.esc(n.title) + '</h3>' +
        (r ? '<p class="text-label-sm text-on-surface-variant">' + D.esc(SCOPE[r.scope] || r.scope) +
          (r.amount ? ' · סכום מוצע: <span class="font-tabular">' + D.esc(D.fmt.ils(r.amount)) + '</span>' : '') + '</p>' : '') +
        '<div class="flex flex-col gap-1.5 py-space-xs text-label-sm">' +
          point('נשלחה', n.sentAt) + point('נפתחה', n.openedAt) + point('בוצעה', n.executedAt) +
        '</div>' +
      '</div>' +
      (r ? '<button type="button" data-open="' + Number(n.id) + '" class="px-space-sm py-1 rounded bg-surface-container-high hover:bg-surface-bright text-on-surface text-label-sm border border-outline-variant">צפייה במצב עדכני</button>' : '') +
    '</li>';
  }

  function render(data) {
    if (window.FinAIAlerts) window.FinAIAlerts.setUnread(data.notifications.filter(unread).length);
    popUp(data);
    var list = $('notification-list');
    if (!list) return;
    list.innerHTML = data.notifications.map(card).join('');
    setText('notification-status', !data.notifications.length ? 'אין עדיין התראות.'
      : data.operator ? '' : 'החשבון הזה לא מורשה לעדכן את מצב ההתראות, ולכן פתיחה לא נרשמת.');
    setText('notification-count', data.notifications.length ? 'מוצגות ' + data.notifications.length + ' התראות אחרונות' : '');
    setText('notification-updated', window.FinAIData.fmt.dateTime(data.now));
  }

  function load() {
    var mine = ++loads;
    return window.FinAIData.get('notifications').then(function (data) {
      if (mine === loads) render(data);
    }).catch(function (err) {
      console.error('[FinAI] notifications failed:', err);
      if (mine !== loads) return;
      // בלי נתונים לא מציגים רשימה או מספרים ישנים.
      var list = $('notification-list');
      if (list) list.innerHTML = '';
      setText('notification-status', 'לא ניתן לטעון את ההתראות כרגע. אפשר לרענן את העמוד.');
      setText('notification-count', '');
      setText('notification-updated', '—');
    });
  }

  /** רושם פתיחה ואז עובר למסך ההמלצה. כשהרישום נכשל עוברים בכל זאת: ההתראה תישאר ״לא נפתחה״. */
  function open(id, url) {
    return window.FinAIData.post('notifications/opened', { id: id }).catch(function (err) {
      console.error('[FinAI] opening was not saved:', err);
    }).then(function () {
      if (url) location.href = url;
      else return load();
    });
  }

  window.FinAINotifications = { load: load, open: open };

  document.addEventListener('DOMContentLoaded', function () {
    if (window.FinAIAlerts) window.FinAIAlerts.onDeliverable(load);
    var list = $('notification-list');
    if (list) list.addEventListener('click', function (e) {
      var button = e.target.closest('[data-open]');
      if (button) open(Number(button.getAttribute('data-open')), RECOMMENDATION_URL);
    });
    load();
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') load(); });
  });
})();
