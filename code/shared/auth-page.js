/* FinAI – מסך 00: כניסה והרשמה. נשען על finai-auth.js. */
(function () {
  'use strict';

  var A = window.FinAIAuth;
  var params = new URLSearchParams(location.search);
  var next = A.safeNext(params.get('next'), '02-home-v2.html');
  var ON = 'flex-1 px-space-md py-1.5 rounded bg-surface-container-high text-primary font-title text-label-md font-semibold shadow-sm';
  var OFF = 'flex-1 px-space-md py-1.5 rounded text-on-surface-variant hover:text-on-surface hover:bg-surface-container text-label-md font-label-md';
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function $(id) { return document.getElementById(id); }

  function setMode(mode) {
    var signup = mode === 'signup';
    $('tab-signin').className = signup ? OFF : ON;
    $('tab-signup').className = signup ? ON : OFF;
    $('tab-signin').setAttribute('aria-selected', String(!signup));
    $('tab-signup').setAttribute('aria-selected', String(signup));
    $('form-signin').classList.toggle('hidden', signup);
    $('form-signin').classList.toggle('flex', !signup);
    $('form-signup').classList.toggle('hidden', !signup);
    $('form-signup').classList.toggle('flex', signup);
    $('auth-title').textContent = signup ? 'יצירת חשבון חדש' : 'כניסה לחשבון';
    document.title = 'FinAI - ' + (signup ? 'הרשמה' : 'כניסה');
    hideMessage();
    history.replaceState(null, '', '?' + new URLSearchParams(Object.assign({}, next !== '02-home-v2.html' ? { next: next } : {}, signup ? { mode: 'signup' } : {})).toString());
  }

  function showMessage(text, kind) {
    var m = $('auth-message');
    m.textContent = text;
    m.className = 'rounded-lg border px-space-md py-space-sm text-body-md font-body-md ' +
      (kind === 'ok' ? 'bg-primary/10 text-primary border-primary/40' : 'bg-error/10 text-error border-error/40');
  }
  function hideMessage() { $('auth-message').className = 'hidden'; }

  function invalid(input, text) {
    input.setAttribute('aria-invalid', 'true');
    input.focus();
    showMessage(text, 'error');
    return false;
  }

  function clearInvalid(form) {
    form.querySelectorAll('[aria-invalid]').forEach(function (i) { i.removeAttribute('aria-invalid'); });
  }

  function busy(form, on, label) {
    var btn = form.querySelector('button[type="submit"]');
    if (on) { btn.dataset.label = btn.textContent; btn.textContent = label; }
    else if (btn.dataset.label) btn.textContent = btn.dataset.label;
    btn.disabled = on;
    form.setAttribute('aria-busy', String(on));
  }

  function onSignIn(e) {
    e.preventDefault();
    var form = e.currentTarget;
    clearInvalid(form);
    var email = $('signin-email'), pass = $('signin-password');
    if (!EMAIL_RE.test(email.value.trim())) return invalid(email, 'נא להזין כתובת אימייל תקינה.');
    if (!pass.value) return invalid(pass, 'נא להזין סיסמה.');
    busy(form, true, 'מתחבר…');
    A.signIn({ email: email.value.trim(), password: pass.value, rememberMe: $('signin-remember').checked })
      .then(function () { location.href = next; })
      .catch(function (err) { busy(form, false); pass.value = ''; invalid(pass, err.message); });
  }

  function onSignUp(e) {
    e.preventDefault();
    var form = e.currentTarget;
    clearInvalid(form);
    var name = $('signup-name'), email = $('signup-email'), pass = $('signup-password'), confirm = $('signup-confirm');
    if (!name.value.trim()) return invalid(name, 'נא להזין שם.');
    if (!EMAIL_RE.test(email.value.trim())) return invalid(email, 'נא להזין כתובת אימייל תקינה.');
    if (pass.value.length < 8) return invalid(pass, 'הסיסמה צריכה להכיל לפחות 8 תווים.');
    if (pass.value !== confirm.value) return invalid(confirm, 'הסיסמאות אינן תואמות.');
    busy(form, true, 'יוצר חשבון…');
    A.signUp({ name: name.value.trim(), email: email.value.trim(), password: pass.value })
      .then(function () { location.href = '01-onboarding-settings.html'; })
      .catch(function (err) {
        busy(form, false);
        if (/USER_ALREADY_EXISTS/.test(err.code)) {
          $('signin-email').value = email.value.trim();
          return invalid(email, err.message);
        }
        invalid(/PASSWORD/.test(err.code) ? pass : email, err.message);
      });
  }

  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('[data-mode]').forEach(function (b) {
      b.addEventListener('click', function () { setMode(b.getAttribute('data-mode')); });
    });
    document.querySelectorAll('[data-toggle]').forEach(function (b) {
      b.addEventListener('click', function () {
        var input = $(b.getAttribute('data-toggle'));
        var show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        b.setAttribute('aria-pressed', String(show));
        b.setAttribute('aria-label', show ? 'הסתרת הסיסמה' : 'הצגת הסיסמה');
        b.firstElementChild.textContent = show ? 'visibility_off' : 'visibility';
      });
    });
    $('form-signin').addEventListener('submit', onSignIn);
    $('form-signup').addEventListener('submit', onSignUp);
    setMode(params.get('mode') === 'signup' ? 'signup' : 'signin');

    // כבר מחובר? ממשיכים ישר
    A.getSession().then(function (s) {
      if (s) showMessage('את/ה כבר מחובר/ת כ-' + (s.user.name || s.user.email) + '. מעבירים…', 'ok');
      if (s) setTimeout(function () { location.href = next; }, 800);
    }).catch(function () { /* offline: stay on the form */ });
  });
})();
