/*
 * FinAI – מסך 04 ביצוע מדומה: מה שאושר וטרם נקנה, מה שכבר נקנה, ומסך קנייה. הנתונים מ-/api/home.
 * לפני קנייה, ובכל שינוי כמות, השרת בודק הכול מחדש (/api/purchase/check), והבדיקה תקפה ל-15 דקות.
 * רישום קנייה עדיין לא מחובר לשרת, ולכן שום לחיצה כאן לא קונה ולא שומרת דבר.
 * אם הטעינה נכשלת לא מוצגים מספרים.
 */
(function () {
  'use strict';

  var SCOPE = { short: 'טווח קצר', medium: 'טווח בינוני' };
  var D, f, esc, data = null, buy = null;

  function $(id) { return document.getElementById(id); }
  function setText(id, text) { $(id).textContent = text; }
  function show(id, on) { $(id).hidden = !on; }
  function round2(n) { return Math.round(n * 100) / 100; }
  // הערכה לתצוגה עד שהבדיקה חוזרת. הסכומים הקובעים מגיעים מהשרת.
  function estimate(q) {
    var c = buy.check, value = round2(q * c.amounts.share);
    var fee = round2(Math.max(c.costModel.feeMin, value * c.costModel.feeRate));
    var conversion = c.price.currency === 'ILS' ? 0 : round2(value * c.costModel.fxCostRate);
    var total = value + fee + conversion;
    var capital = data.units.filter(function (u) { return u.scope === buy.rec.scope; })[0].capital;
    return { fee: fee, conversion: conversion, total: total, cashLeft: c.cash - total, percent: c.amounts.percent + (q - c.quantity) * c.amounts.share / capital * 100 };
  }
  function shares(q) { return q === 1 ? 'מניה אחת' : q + ' מניות'; }
  function isSale(r) { return r.action === 'sell' || r.action === 'reduce'; }

  function renderLists() {
    $('exec-approved').innerHTML = data.toExecute.map(function (r) {
      return '<div class="card row"><div><strong>' + esc(r.stocks.name) + '</strong> · ' + SCOPE[r.scope] +
        '<div class="stamp">' + (r.proposed_amount_ils ? 'כ-' + f.ils(Number(r.proposed_amount_ils)) + ' · ' : '') + 'הומלצה ' + f.dateTime(r.created_at) + '</div></div>' +
        (isSale(r) ? '<span class="stamp">מכירה עדיין לא זמינה במסך הזה</span>' : '<a class="btn primary" href="#buy-' + Number(r.id) + '">להמשיך לקנייה</a>') + '</div>';
    }).join('') || '<p class="stamp">אין כרגע המלצה שאישרת ועוד לא קנית.</p>';
    $('exec-bought').innerHTML = data.holdings.map(function (h) {
      return '<div class="card row"><div><strong>' + esc(h.name) + '</strong> · ' + shares(Number(h.quantity)) + ' · ' + SCOPE[h.scope] +
        '<div class="stamp">נקנה ' + f.dateTime(h.series[0].at) + '</div></div><b>' + f.ils(h.cost) + '</b></div>';
    }).join('') || '<p class="stamp">עוד לא קנית מניות.</p>';
  }

  function openBuy(r) {
    leave();
    buy = { rec: r, check: null, quantity: Math.max(1, Number(r.proposed_quantity) || 1), timer: null, expires: 0 };
    setText('exec-title', 'לקנות ' + r.stocks.name + '?');
    setText('exec-sub', r.stocks.ticker + ' · ' + SCOPE[r.scope]);
    show('exec-form', false);
    $('exec-money').value = '';
    verify();
  }

  function leave() {
    if (buy) clearTimeout(buy.timer);
    buy = null;
  }

  /** בדיקה מחודשת בשרת. עד שהיא חוזרת ותקינה אי אפשר ללחוץ על קנייה. */
  function verify() {
    var mine = buy, q = buy.quantity;
    clearTimeout(buy.timer);
    buy.expires = 0;
    $('exec-buy').disabled = true;
    show('exec-recheck', false);
    setText(buy.check ? 'exec-check' : 'exec-blocked', 'בודק את הקנייה מול הנתונים העדכניים…');
    return D.post('purchase/check', { recommendation: buy.rec.id, quantity: q }).then(function (c) {
      // תשובה על כמות או על המלצה שכבר לא מוצגות.
      if (buy === mine && buy.quantity === q) checked(c);
    }).catch(function (err) {
      if (buy !== mine || buy.quantity !== q) return;
      console.error('[FinAI] purchase check failed:', err);
      stop('הבדיקה לא הצליחה, ולכן אי אפשר לקנות כרגע. לא מוצגים מספרים עד שהבדיקה תצליח.');
    });
  }

  function stop(text) {
    buy.check = null;
    show('exec-form', false);
    show('exec-recheck', true);
    setText('exec-check', '');
    setText('exec-blocked', text);
  }

  function checked(c) {
    var fixed = c.reasons.filter(function (r) { return !r.quantity; });
    if (fixed.length || !c.amounts || c.maxQuantity < 1) {
      return stop(c.reasons.map(function (r) { return r.text; }).join('\n') + '\nנבדק ב-' + f.dateTime(c.checkedAt) + '.');
    }
    buy.check = c;
    buy.recommended = Math.min(Number(buy.rec.proposed_quantity) || 1, c.maxQuantity);
    setText('exec-blocked', '');
    show('exec-form', true);
    $('exec-slider').max = c.maxQuantity;
    setText('exec-recommended', 'מומלץ (' + buy.recommended + ')');
    setText('exec-max', 'מקסימום (' + c.maxQuantity + ')');
    if (buy.quantity > c.maxQuantity) return set(c.maxQuantity, 'הכמות הוקטנה למקסימום שהמזומן והמדיניות מאפשרים.');
    render(c.amounts);
    setText('exec-price', f.ils2(c.amounts.share));
    setText('exec-price-date', 'מחיר סגירה ' + (c.price.currency === 'ILS' ? f.ils2(c.price.value) : f.usd2(c.price.value)) + ' מ-' + f.dateTime(c.price.asOf) + ' (' + c.price.source + ')' +
      (c.rate ? ' · שער דולר ₪' + c.rate.value.toFixed(4) + ' מ-' + f.dateTime(c.rate.asOf) + ' (' + c.rate.source + ')' : ''));
    setText('exec-change', c.reference ? 'שינוי במחיר המניה מאז ההמלצה: ' + f.pct(c.reference.changePct / 100) : '');
    setText('exec-costs', 'מודל העלויות: ' + c.costModel.status);
    setText('exec-policy', 'תקרה למניה אחת לפי המדיניות שאישרת: ' + c.maxStockPercent + '%');
    setText('exec-warnings', c.warnings.map(function (w) { return w.text; }).join('\n'));
    if (!c.valid) return setText('exec-check', c.reasons.map(function (r) { return r.text; }).join('\n'));
    // לפי משך התוקף ולא לפי השעה, כי שעון המחשב יכול להיות שגוי.
    var validFor = Date.parse(c.validUntil) - Date.parse(c.checkedAt);
    buy.expires = Date.now() + validFor;
    buy.timer = setTimeout(expire, validFor);
    setText('exec-check', 'הבדיקה תקינה. נבדק ב-' + f.dateTime(c.checkedAt) + ', תקף עד ' + f.dateTime(c.validUntil) + '.');
    $('exec-buy').disabled = false;
  }

  function expire() {
    buy.expires = 0;
    $('exec-buy').disabled = true;
    show('exec-recheck', true);
    setText('exec-check', 'עברו 15 דקות מהבדיקה, ולכן היא כבר לא תקפה. צריך לבדוק שוב.');
  }

  function render(a) {
    setText('exec-fee', f.ils2(a.fee));
    setText('exec-conversion', f.ils2(a.conversion));
    setText('exec-total', f.ils2(a.total));
    setText('exec-left', f.ils2(a.cashLeft));
    setText('exec-share', a.percent.toFixed(1) + '%');
    renderQuantity();
  }

  function renderQuantity() {
    var q = buy.quantity, max = buy.check.maxQuantity, proposed = Number(buy.rec.proposed_quantity);
    setText('exec-qty', String(q));
    $('exec-slider').value = q;
    $('exec-minus').disabled = q <= 1;
    $('exec-plus').disabled = q >= max;
    setText('exec-hint', buy.hint || (q > proposed ? 'זה יותר ממה שהומלץ (' + proposed + ').' : q < proposed ? 'זה פחות ממה שהומלץ (' + proposed + ').' : 'זו הכמות המומלצת.'));
    setText('exec-buy', 'לקנות ' + shares(q) + ' (כסף מדומה)');
    setText('exec-result', '');
  }

  /** כמות חדשה: הערכה מיידית במסך, ובדיקה חדשה בשרת כשהמשתמש מפסיק לשנות. */
  function set(n, hint) {
    buy.quantity = Math.min(buy.check.maxQuantity, Math.max(1, n));
    buy.hint = hint || '';
    buy.expires = 0;
    $('exec-buy').disabled = true;
    show('exec-recheck', false);
    render(estimate(buy.quantity));
    setText('exec-check', 'בודק את הכמות החדשה…');
    clearTimeout(buy.timer);
    buy.timer = setTimeout(verify, 300);
  }

  function fromAmount() {
    var amount = Number($('exec-money').value.replace(/[,\s₪]/g, ''));
    if (!(amount > 0)) return;
    var n = 0, max = buy.check.maxQuantity;
    while (n < max && estimate(n + 1).total <= amount) n++;
    set(n, n === 0 ? 'הסכום קטן ממחיר של מניה אחת.' : n === max && amount > estimate(max).total ? 'אפשר לקנות עד ' + shares(max) + ' לפי המזומן והמדיניות.' : '');
  }

  function route() {
    var id = /^#buy-(\d+)$/.exec(window.location.hash);
    var r = id && data.toExecute.filter(function (x) { return x.id === Number(id[1]) && !isSale(x); })[0];
    show('exec-lists', !r);
    show('exec-view', Boolean(r));
    if (r) openBuy(r); else leave();
  }

  function load() {
    setText('exec-status', 'טוען נתונים…');
    show('exec-retry', false);
    return D.get('home').then(function (d) {
      data = d;
      setText('exec-status', 'כסף מדומה' + (d.pricesAsOf ? ' · מחירי התיק מ-' + f.dateTime(d.pricesAsOf) : ''));
      renderLists();
      route();
    }).catch(function (err) {
      console.error('[FinAI] execution data failed:', err);
      show('exec-lists', false);
      show('exec-view', false);
      show('exec-retry', true);
      setText('exec-status', 'לא ניתן לטעון את הנתונים כרגע. לא מוצגים מספרים עד שהטעינה תצליח.');
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    D = window.FinAIData; f = D.fmt; esc = D.esc;
    $('exec-retry').addEventListener('click', load);
    $('exec-minus').addEventListener('click', function () { set(buy.quantity - 1); });
    $('exec-plus').addEventListener('click', function () { set(buy.quantity + 1); });
    $('exec-slider').addEventListener('input', function () { set(Number($('exec-slider').value)); });
    $('exec-one').addEventListener('click', function () { set(1); });
    $('exec-recommended').addEventListener('click', function () { set(buy.recommended); });
    $('exec-max').addEventListener('click', function () { set(buy.check.maxQuantity); });
    $('exec-money').addEventListener('change', fromAmount);
    $('exec-recheck').addEventListener('click', verify);
    $('exec-buy').addEventListener('click', function () {
      if (!buy.expires) return;
      // טיימר יכול להתעכב כשהמחשב ישן.
      if (Date.now() >= buy.expires) return expire();
      setText('exec-result', 'שום דבר לא נקנה: רישום קנייה עדיין לא מחובר לשרת, ולכן התיק והמזומן לא השתנו.');
    });
    window.addEventListener('hashchange', function () { if (data) route(); });
    load();
  });
})();
