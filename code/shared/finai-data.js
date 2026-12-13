/*
 * FinAI – לקוח קריאה ל-Neon Data API (כסף מדומה, נתונים סינתטיים).
 *
 * הכתובות כאן ציבוריות ואינן סודות: הגישה נאכפת במסד הנתונים עצמו
 * (GRANT SELECT בלבד + RLS לקריאה בלבד לתפקידים anonymous/authenticated,
 * ו-CORS מוגבל למקור התצוגה המקומית). אין כאן connection string ואין מפתח.
 *
 * שימוש:
 *   const rows = await FinAIData.query('holdings', { select: '*', scope: 'eq.short' });
 */
(function () {
  'use strict';

  var CONFIG = {
    apiUrl: 'https://ep-little-field-bhju77hw.apirest.c-10.eu-central-1.aws.neon.tech/neondb/rest/v1',
    authUrl: 'https://ep-little-field-bhju77hw.neonauth.c-10.eu-central-1.aws.neon.tech/neondb/auth',
    tokenKey: 'finai.anonToken',
    // רענון הטוקן דקה לפני שפג תוקפו
    refreshMarginSec: 60
  };

  var inflight = null;

  function readCachedToken() {
    try {
      var raw = sessionStorage.getItem(CONFIG.tokenKey);
      if (!raw) return null;
      var t = JSON.parse(raw);
      if (t && t.token && t.expires_at - CONFIG.refreshMarginSec > Date.now() / 1000) return t.token;
    } catch (e) { /* storage unavailable or corrupt – fetch a fresh token */ }
    return null;
  }

  // משתמש מחובר → JWT שלו (role: authenticated); אחרת טוקן אנונימי
  function getToken() {
    if (window.FinAIAuth) {
      return window.FinAIAuth.getJwt().then(function (jwt) { return jwt || getAnonToken(); });
    }
    return getAnonToken();
  }

  function getAnonToken() {
    var cached = readCachedToken();
    if (cached) return Promise.resolve(cached);
    if (inflight) return inflight;
    inflight = fetch(CONFIG.authUrl + '/token/anonymous', { credentials: 'omit' })
      .then(function (res) {
        if (!res.ok) throw new Error('auth ' + res.status);
        return res.json();
      })
      .then(function (t) {
        try { sessionStorage.setItem(CONFIG.tokenKey, JSON.stringify(t)); } catch (e) { /* ignore */ }
        return t.token;
      })
      .finally(function () { inflight = null; });
    return inflight;
  }

  /** GET /{table}?{params} → מערך שורות. params הוא אובייקט של פרמטרי PostgREST. */
  function query(table, params) {
    var qs = new URLSearchParams(params || {}).toString();
    var url = CONFIG.apiUrl + '/' + encodeURIComponent(table) + (qs ? '?' + qs : '');
    return getToken().then(function (token) {
      return fetch(url, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } });
    }).then(function (res) {
      if (res.status === 401) {
        // הטוקן נדחה – מנקים ומנסים פעם אחת נוספת
        try { sessionStorage.removeItem(CONFIG.tokenKey); sessionStorage.removeItem('finai.userJwt'); } catch (e) { /* ignore */ }
        return getToken().then(function (token) {
          return fetch(url, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } });
        });
      }
      return res;
    }).then(function (res) {
      if (!res.ok) throw new Error(table + ' ' + res.status);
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
    config: CONFIG,
    query: query,
    getToken: getToken,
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
