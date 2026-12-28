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

  function request(path, body) {
    return window.FinAIAuth.getJwt().then(function (token) {
      if (!token) throw Object.assign(new Error('not signed in'), { code: 'unauthorized', status: 401 });
      var options = { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } };
      if (body) {
        options.method = 'POST';
        options.headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(body);
      }
      return fetch('/api/' + path, options);
    });
  }

  /** טוקן שנדחה מוחלף פעם אחת בטוקן חדש. */
  function send(path, body) {
    return request(path, body).then(function (res) {
      if (res.status !== 401) return res;
      window.FinAIAuth.clearTokens();
      return request(path, body);
    });
  }

  /** GET /api/{path} → JSON. */
  function get(path) {
    return send(path).then(function (res) {
      if (!res.ok) throw new Error(path + ' ' + res.status);
      return res.json();
    });
  }

  /** POST /api/{path} → JSON. בסירוב, err.code הוא הסיבה שהשרת נתן ו-err.status הוא קוד התשובה. */
  function post(path, body) {
    return send(path, body).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.ok) return data;
        var err = new Error(path + ' ' + res.status);
        err.code = data.error;
        err.status = res.status;
        throw err;
      });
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
    post: post,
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
