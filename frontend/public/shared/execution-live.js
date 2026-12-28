/*
 * FinAI – מסך 04 ביצוע מדומה: מה שאושר וטרם נקנה, מה שכבר נקנה, ומסך קנייה. הנתונים מ-/api/home.
 * רישום קנייה עדיין לא מחובר לשרת, ולכן שום לחיצה כאן לא קונה ולא שומרת דבר.
 * אם הטעינה נכשלת לא מוצגים מספרים.
 */
(function () {
  'use strict';

  var SCOPE = { short: 'טווח קצר', medium: 'טווח בינוני' };
  var NA = 'לא ניתן להערכה';
  var D, f, esc, data = null, buy = null;

  function $(id) { return document.getElementById(id); }
  function setText(id, text) { $(id).textContent = text; }
  function show(id, on) { $(id).hidden = !on; }
  function round2(n) { return Math.round(n * 100) / 100; }
  // אותו חישוב כמו ב-check_execution במסד, שקובע את הסכום שנשמר.
  function fee(value) { return round2(Math.max(data.costModel.feeMin, value * data.costModel.feeRate)); }
  function conversion(value) { return buy.rec.stocks.currency === 'ILS' ? 0 : round2(value * data.costModel.fxCostRate); }
  function cost(q) { var value = round2(q * buy.price); return value + fee(value) + conversion(value); }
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

  /** מה מונע קנייה עכשיו, לפי כללי המוצר. */
  function blocker(r, unit, max) {
    var total = data.units.filter(function (u) { return u.scope === 'total'; })[0];
    if (data.user && data.user.availability === 'לא זמין') return 'הזמינות מוגדרת כ״לא זמין״, ולכן אי אפשר לקנות עכשיו.';
    if (unit.status === 'paused' || (total && total.status === 'paused')) return 'הקניות מושהות, כי הירידה עברה את סף 10%.';
    if (!buy.price) return 'להמלצה הזו אין מחיר, ולכן אי אפשר לקנות.';
    if (!data.costModel) return 'לא הוגדר מודל עלויות, ולכן אי אפשר לחשב את העלות של הקנייה.';
    return max < 1 ? 'המזומן הפנוי לא מספיק למניה אחת.' : '';
  }

  function openBuy(r) {
    var unit = data.units.filter(function (u) { return u.scope === r.scope; })[0];
    var quantity = Number(r.proposed_quantity), amount = Number(r.proposed_amount_ils);
    buy = { rec: r, unit: unit, price: quantity > 0 && amount > 0 ? amount / quantity : 0, max: 0 };
    if (buy.price && data.costModel) while (cost(buy.max + 1) <= unit.cash) buy.max++;
    buy.recommended = Math.min(quantity || 1, buy.max);
    var blocked = blocker(r, unit, buy.max);
    setText('exec-title', 'לקנות ' + r.stocks.name + '?');
    setText('exec-sub', r.stocks.ticker + ' · ' + SCOPE[r.scope]);
    setText('exec-blocked', blocked);
    show('exec-form', !blocked);
    if (blocked) return;
    $('exec-slider').max = buy.max;
    setText('exec-recommended', 'מומלץ (' + buy.recommended + ')');
    setText('exec-max', 'מקסימום (' + buy.max + ')');
    $('exec-money').value = '';
    set(buy.recommended);
  }

  function set(n, hint) {
    var q = Math.min(buy.max, Math.max(1, n)), value = q * buy.price, proposed = Number(buy.rec.proposed_quantity);
    var held = data.holdings.filter(function (h) { return h.ticker === buy.rec.stocks.ticker && h.scope === buy.rec.scope; });
    var known = held.every(function (h) { return h.value != null; });
    var already = held.reduce(function (sum, h) { return sum + h.value; }, 0);
    buy.quantity = q;
    setText('exec-qty', String(q));
    $('exec-slider').value = q;
    $('exec-minus').disabled = q === 1;
    $('exec-plus').disabled = q === buy.max;
    setText('exec-price', f.ils2(buy.price));
    setText('exec-price-date', 'מחיר לפי ההמלצה מ-' + f.dateTime(buy.rec.created_at) + ', לא מחיר עדכני. לפני קנייה המחיר חייב להיבדק מחדש.');
    setText('exec-fee', f.ils2(fee(value)));
    setText('exec-conversion', f.ils2(conversion(value)));
    setText('exec-costs', 'מודל העלויות: ' + data.costModel.status);
    setText('exec-total', f.ils2(cost(q)));
    setText('exec-left', f.ils2(buy.unit.cash - cost(q)));
    setText('exec-share', known ? ((already + value) / buy.unit.capital * 100).toFixed(1) + '%' : NA);
    setText('exec-policy', 'תקרת ריכוז: ' + (data.policyStatus || 'אין נתון'));
    setText('exec-hint', hint || (q > proposed ? 'זה יותר ממה שהומלץ (' + proposed + ').' : q < proposed ? 'זה פחות ממה שהומלץ (' + proposed + ').' : 'זו הכמות המומלצת.'));
    setText('exec-buy', 'לקנות ' + shares(q) + ' (כסף מדומה)');
    setText('exec-result', '');
  }

  function fromAmount() {
    var amount = Number($('exec-money').value.replace(/[,\s₪]/g, ''));
    if (!(amount > 0)) return;
    var n = 0;
    while (n < buy.max && cost(n + 1) <= amount) n++;
    set(n, n === 0 ? 'הסכום קטן ממחיר של מניה אחת.' : n === buy.max && amount > cost(buy.max) ? 'אפשר לקנות עד ' + shares(buy.max) + ' במזומן הפנוי.' : '');
  }

  function route() {
    var id = /^#buy-(\d+)$/.exec(window.location.hash);
    var r = id && data.toExecute.filter(function (x) { return x.id === Number(id[1]) && !isSale(x); })[0];
    show('exec-lists', !r);
    show('exec-view', Boolean(r));
    if (r) openBuy(r);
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
    $('exec-max').addEventListener('click', function () { set(buy.max); });
    $('exec-money').addEventListener('change', fromAmount);
    $('exec-buy').addEventListener('click', function () {
      setText('exec-result', 'שום דבר לא נקנה: רישום קנייה עדיין לא מחובר לשרת, ולכן התיק והמזומן לא השתנו.');
    });
    window.addEventListener('hashchange', function () { if (data) route(); });
    load();
  });
})();
