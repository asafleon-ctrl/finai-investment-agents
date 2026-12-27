/*
 * FinAI – הזדהות משתמשים מול Neon Auth (Better Auth מנוהל), בלי SDK.
 *
 * - כניסה/הרשמה: POST {authUrl}/sign-in/email, /sign-up/email. השרת מחזיר עוגיית סשן
 *   HttpOnly (לא נגישה ל-JS) ואת פרטי המשתמש.
 * - JWT ל-backend: GET {authUrl}/token עם העוגייה. נשמר ב-sessionStorage עד שפג תוקפו.
 * - הגנה על מסכים: כל מסך שטוען את הקובץ דורש משתמש מחובר, אלא אם יש בו
 *   <meta name="finai-auth" content="public">.
 * - סיסמאות לא נשמרות בשום מקום בצד הלקוח.
 */
(function () {
  'use strict';

  // config.js מגיע מהשרת ומגדיר את ענף Neon של הסביבה. ברירת המחדל היא production.
  var AUTH_URL = (window.FINAI_CONFIG && window.FINAI_CONFIG.authUrl) || 'https://ep-little-field-bhju77hw.neonauth.c-10.eu-central-1.aws.neon.tech/neondb/auth';
  var LOGIN_PAGE = '00-auth.html';
  var JWT_KEY = 'finai.userJwt';
  var MARGIN_SEC = 60;

  var ERRORS = {
    INVALID_EMAIL_OR_PASSWORD: 'האימייל או הסיסמה שגויים.',
    USER_ALREADY_EXISTS: 'כבר קיים משתמש עם האימייל הזה. אפשר להיכנס במקום להירשם.',
    USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: 'כבר קיים משתמש עם האימייל הזה. אפשר להיכנס במקום להירשם.',
    PASSWORD_TOO_SHORT: 'הסיסמה קצרה מדי – לפחות 8 תווים.',
    PASSWORD_TOO_LONG: 'הסיסמה ארוכה מדי.',
    INVALID_EMAIL: 'כתובת האימייל אינה תקינה.',
    EMAIL_NOT_VERIFIED: 'יש לאמת את כתובת האימייל לפני הכניסה.'
  };

  function authFetch(path, opts) {
    opts = opts || {};
    return fetch(AUTH_URL + path, {
      method: opts.method || 'GET',
      credentials: 'include',
      headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
  }

  function errorFrom(res, body) {
    var code = body && body.code;
    var msg = (code && ERRORS[code]) ||
      (res.status === 429 ? 'יותר מדי ניסיונות. נסו שוב בעוד דקה.' : 'הפעולה נכשלה (' + res.status + '). נסו שוב.');
    var err = new Error(msg);
    err.code = code || String(res.status);
    return err;
  }

  function postJson(path, body) {
    return authFetch(path, { method: 'POST', body: body }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        if (!res.ok) throw errorFrom(res, data);
        return data;
      });
    });
  }

  function clearTokens() {
    try { sessionStorage.removeItem(JWT_KEY); } catch (e) { /* ignore */ }
  }

  function jwtExp(jwt) {
    try {
      var payload = JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
      return payload.exp || 0;
    } catch (e) { return 0; }
  }

  // ---------- API ציבורי ----------

  function signUp(input) {
    clearTokens();
    return postJson('/sign-up/email', { name: input.name, email: input.email, password: input.password });
  }

  function signIn(input) {
    clearTokens();
    return postJson('/sign-in/email', { email: input.email, password: input.password, rememberMe: !!input.rememberMe });
  }

  function signOut() {
    clearTokens();
    sessionCache = null;
    return authFetch('/sign-out', { method: 'POST', body: {} }).catch(function () { /* still signed out locally */ });
  }

  var sessionCache = null;
  /** מחזיר { user, session } או null אם אין משתמש מחובר. זורק שגיאה רק בכשל רשת. */
  function getSession() {
    if (sessionCache) return sessionCache;
    sessionCache = authFetch('/get-session').then(function (res) {
      if (res.status === 401) return null;
      if (!res.ok) throw new Error('get-session ' + res.status);
      return res.json();
    }).then(function (data) {
      return data && data.user ? data : null;
    }).catch(function (e) { sessionCache = null; throw e; });
    return sessionCache;
  }

  /** JWT של המשתמש המחובר (role: authenticated) ל-backend, או null. */
  function getJwt() {
    try {
      var cached = sessionStorage.getItem(JWT_KEY);
      if (cached && jwtExp(cached) - MARGIN_SEC > Date.now() / 1000) return Promise.resolve(cached);
    } catch (e) { /* ignore */ }
    return authFetch('/token').then(function (res) {
      if (!res.ok) return null;
      return res.json().then(function (d) {
        if (!d || !d.token) return null;
        try { sessionStorage.setItem(JWT_KEY, d.token); } catch (e) { /* ignore */ }
        return d.token;
      });
    }).catch(function () { return null; });
  }

  /** מפנה למסך הכניסה אם אין משתמש. next מאפשר לחזור למסך הנוכחי אחרי הכניסה. */
  function loginUrl() {
    var here = location.pathname.split('/').pop() + location.search + location.hash;
    return LOGIN_PAGE + '?next=' + encodeURIComponent(here);
  }

  /** מקבל רק נתיב יחסי בתוך התיקייה, כדי שלא יהיה אפשר להפנות לאתר חיצוני. */
  function safeNext(raw, fallback) {
    if (!raw) return fallback;
    return /^[a-z0-9][a-z0-9._-]*\.html([?#].*)?$/i.test(raw) ? raw : fallback;
  }

  // ---------- רכיב משתמש בממשק ----------

  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (text != null) e.textContent = text;
    return e;
  }

  function mountUserWidget(user) {
    if (document.getElementById('finai-user')) return;
    var box = el('div', { id: 'finai-user', class: 'mt-space-md p-space-sm rounded-lg bg-surface-container-low border border-outline-variant/60 flex items-center gap-space-sm' });
    var avatar = el('span', { 'aria-hidden': 'true', class: 'material-symbols-outlined text-primary text-xl' }, 'account_circle');
    var info = el('div', { class: 'min-w-0 flex-1' });
    info.appendChild(el('div', { class: 'text-label-md font-label-md text-on-surface font-semibold truncate' }, user.name || user.email));
    info.appendChild(el('div', { class: 'text-[11px] text-on-surface-variant truncate', dir: 'ltr' }, user.email));
    var out = el('button', { type: 'button', class: 'px-2 py-1 rounded border border-outline-variant text-on-surface-variant hover:text-on-surface hover:bg-surface-container text-label-sm font-label-sm', 'aria-label': 'יציאה מהחשבון' }, 'יציאה');
    out.addEventListener('click', function () {
      out.disabled = true;
      signOut().then(function () { location.href = LOGIN_PAGE; });
    });
    box.appendChild(avatar); box.appendChild(info); box.appendChild(out);

    var nav = document.querySelector('nav[aria-label="תפריט צד"]');
    if (nav) {
      nav.parentNode.insertBefore(box, nav.nextSibling);
    } else {
      // מסכים בלי סרגל צד: פינה תחתונה בצד ההתחלה (ימין ב-RTL); תפריט הנגישות בצד השני
      box.style.cssText = 'position:fixed;inset-block-end:1rem;inset-inline-start:1rem;z-index:60;max-width:18rem;margin:0';
      box.classList.add('shadow-lg');
      document.body.appendChild(box);
    }
  }

  function showAuthWarning() {
    if (document.getElementById('finai-auth-warning')) return;
    var w = el('div', { id: 'finai-auth-warning', role: 'status', class: 'bg-tertiary/10 text-tertiary border-b border-tertiary/40 text-center text-label-md font-label-md py-1' },
      'לא ניתן לבדוק את מצב ההתחברות כרגע (בעיית רשת). חלק מהנתונים עלולים לא להיטען.');
    document.body.insertBefore(w, document.body.firstChild);
  }

  function guard() {
    var meta = document.querySelector('meta[name="finai-auth"]');
    if (meta && meta.content === 'public') return;
    getSession().then(function (s) {
      if (!s) { location.replace(loginUrl()); return; }
      var mount = function () { mountUserWidget(s.user); };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
    }).catch(function () {
      // כשל רשת: לא ננעלים מחוץ לסימולטור, אבל מסמנים זאת בבירור
      var warn = function () { showAuthWarning(); };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', warn); else warn();
    });
  }

  window.FinAIAuth = {
    authUrl: AUTH_URL,
    signUp: signUp,
    signIn: signIn,
    signOut: signOut,
    getSession: getSession,
    getJwt: getJwt,
    clearTokens: clearTokens,
    safeNext: safeNext
  };

  guard();
})();
