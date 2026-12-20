/*
 * FinAI – לקוח ל-API של ה-backend (כסף מדומה, נתונים סינתטיים).
 *
 * הבקשות יוצאות לאותו מקור (/api/...), ושרת ה-frontend מעביר אותן ל-backend.
 * כל בקשה נושאת את הטוקן של המשתמש המחובר; ה-backend מאמת אותו.
 *
 * שימוש:
 *   const data = await FinAIData.get('holdings');
 */
(function () {
  'use strict';

  function request(path) {
    return window.FinAIAuth.getJwt().then(function (token) {
      if (!token) throw new Error('not signed in');
      return fetch('/api/' + path, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } });
    });
  }

  /** GET /api/{path} → JSON. טוקן שנדחה מוחלף פעם אחת בטוקן חדש. */
  function get(path) {
    return request(path).then(function (res) {
      if (res.status !== 401) return res;
      window.FinAIAuth.clearTokens();
      return request(path);
    }).then(function (res) {
      if (!res.ok) throw new Error(path + ' ' + res.status);
      return res.json();
    });
  }

  // ---------- עזרי תצוגה משותפים ----------
  var nfIls = new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS', maximumFractionDigits: 0 });
  var nfIls2 = new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  var nfUsd2 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  var nfPct = new Intl.NumberFormat('he-IL', { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' });
  var dtf = new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  var df = new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric' });

  function signedIls(n) {
    var s = nfIls.format(Math.abs(n));
    return (n > 0 ? '+' : n < 0 ? '−' : '') + s;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  window.FinAIData = {
    get: get,
    fmt: {
      ils: function (n) { return nfIls.format(n); },
      ils2: function (n) { return nfIls2.format(n); },
      usd2: function (n) { return nfUsd2.format(n); },
      pct: function (n) { return nfPct.format(n); },
      signedIls: signedIls,
      dateTime: function (iso) { return dtf.format(new Date(iso)); },
      date: function (iso) { return df.format(new Date(iso)); }
    },
    esc: esc
  };
})();
