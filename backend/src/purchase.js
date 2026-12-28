import { costsPaid, tradeCosts } from './costs.js';
import { summarizeUnit } from './home.js';
import { describePrice, describeRate, loadPrices, loadRates } from './market-data.js';

/** docs/spec.md, "עדכניות מחיר ושער": a trade may rely on a check for 15 minutes at most. */
export const CHECK_MINUTES = 15;
export const MAX_QUANTITY = 1_000_000;

const SCOPE = { short: 'הטווח הקצר', medium: 'הטווח הבינוני' };
const ils = (n) => `₪${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const isPercent = (n) => typeof n === 'number' && n > 0 && n <= 100;

/**
 * Checks a purchase again, just before it: every product rule, against the newest data. It only reads and never buys.
 * The database (check_execution) enforces most of these rules too; here each one gets a reason in Hebrew.
 * Whatever cannot be verified blocks the purchase or is returned as a warning; it is never passed over.
 * Returns null when there is no such recommendation.
 */
export async function checkPurchase(query, { recommendation: id, quantity }, now = Date.now()) {
  const [recommendations, holdings, scopes, portfolios, policies, models, executions, events, users, rates] = await Promise.all([
    query('recommendations', {
      select: 'id,stock_id,scope,agent_d_decision,action,user_status,replaces_id,is_synthetic,reference_price,proposed_quantity,stocks(ticker,name,market,currency,sector)',
      or: `(id.eq.${id},replaces_id.eq.${id})`
    }),
    query('holdings', { select: 'scope,quantity,cost_ils,stock_id,stocks(ticker,market,currency)' }),
    query('scopes', { select: 'id,scope,initial_capital,review_threshold,pause_threshold,status' }),
    query('portfolios', { select: 'experiment_start,experiment_end', limit: '1' }),
    query('diversification_policies', { select: 'status,policy', order: 'proposed_at.desc,id.desc', limit: '1' }),
    query('cost_models', { select: 'fee_rate,fee_min_ils,fx_cost_rate,status', order: 'proposed_at.desc,id.desc', limit: '1' }),
    query('executions', { select: 'recommendation_id,side,quantity,amount_ils,fee_ils,fx_cost_ils,executed_at,recommendations(scope,stock_id,is_synthetic,stocks(ticker,market,currency,sector))' }),
    query('risk_events', { select: 'scope_id,level,resolved_at,resolution_note' }),
    query('app_users', { select: 'availability', limit: '1' }),
    loadRates(query, 1)
  ]);
  const rec = recommendations.find((r) => r.id === id);
  if (!rec) return null;

  const held = holdings.filter((h) => h.quantity > 0);
  // The sector limit counts real trades only, like the database (0014): not the holdings table and not invented trades.
  const traded = new Map();
  for (const e of executions) {
    const { scope, stock_id: stock, is_synthetic: invented, stocks } = e.recommendations;
    if (scope !== rec.scope || invented !== false) continue;
    const row = traded.get(stock) ?? { stock, ...stocks, quantity: 0 };
    row.quantity += (e.side === 'sell' ? -1 : 1) * Number(e.quantity);
    traded.set(stock, row);
  }
  const sectorHeld = [...traded.values()].filter((t) => t.quantity > 0);
  const stockIds = [...new Set([rec.stock_id, ...held.map((h) => h.stock_id), ...sectorHeld.map((t) => t.stock)])];
  const prices = new Map(await Promise.all(stockIds.map(async (stock) => [stock, await loadPrices(query, stock, 1)])));

  const reasons = [];
  const warnings = [];
  // `quantity: true` marks a reason that another quantity can solve.
  const block = (code, text, byQuantity = false) => reasons.push({ code, text, quantity: byQuantity });
  const warn = (code, text) => warnings.push({ code, text });
  const { ticker, market, currency, sector } = rec.stocks;

  // The recommendation
  if (rec.agent_d_decision !== 'להמליץ' || rec.user_status !== 'אושר') block('not_approved', 'ההמלצה הזו לא אושרה, ולכן אי אפשר לקנות לפיה.');
  else if (rec.action !== 'buy') block('not_a_purchase', 'ההמלצה הזו אינה המלצת קנייה.');
  if (rec.is_synthetic) block('sample', 'זו המלצה לדוגמה עם נתונים מומצאים, ולכן אי אפשר לקנות לפיה.');
  if (recommendations.some((r) => r.replaces_id === id)) block('replaced', 'יש המלצה חדשה יותר על המניה הזו, והיא מחליפה את ההמלצה הזו.');
  if (executions.some((e) => e.recommendation_id === id)) block('already_bought', 'כבר קנית לפי ההמלצה הזו.');

  // The time and the user
  const [portfolio] = portfolios;
  if (!(portfolio && now >= Date.parse(portfolio.experiment_start))) block('before_experiment', 'הניסוי עוד לא התחיל.');
  else if (!(now < Date.parse(portfolio.experiment_end))) block('after_experiment', 'הניסוי הסתיים, ולכן לא נרשמות עוד קניות.');
  if (users[0]?.availability !== 'זמין') block('unavailable', 'הזמינות אינה מוגדרת כ״זמין״, ולכן אי אפשר לקנות עכשיו.');

  // Pauses: a stored one, an event that no documented decision closed, or a drop that today's prices show
  const units = scopes.filter((s) => s.scope === 'total' || s.scope === rec.scope).map((s) => {
    const inScope = s.scope === 'total' ? holdings : holdings.filter((h) => h.scope === s.scope);
    const open = events.some((e) => Number(e.level) === 10 && e.scope_id === s.id && !(e.resolved_at && e.resolution_note?.trim()));
    const measured = summarizeUnit(s, inScope, costsPaid(executions, s.scope), prices, rates, now);
    // summarizeUnit keeps the stricter stored status, so whether the value was measured is asked separately.
    return { status: open ? 'paused' : measured.status, unknown: measured.value === null || measured.stale };
  });
  if (units.length < 2) block('no_scope', 'אין נתונים על התקציב של הטווח הזה.');
  if (units.some((u) => u.status === 'paused')) block('paused', 'הקניות מושהות, כי הירידה הגיעה לסף 10%. חידוש דורש החלטה מתועדת.');
  else {
    if (units.some((u) => u.status === 'review')) warn('review', 'הירידה הגיעה לסף 5%, ונדרשת בדיקה. הקניות לא מושהות.');
    if (units.some((u) => u.unknown)) warn('risk_unknown', 'לא ניתן לוודא שהתיק לא עבר סף סיכון, כי חסר מחיר עדכני לחלק מההחזקות.');
  }

  // The price and the rate
  const price = describePrice(prices.get(rec.stock_id)[0], market, now);
  const rate = currency === 'ILS' ? null : describeRate(rates[0], now);
  const refresh = 'צריך לעדכן מחירים בדף הבית ולבדוק שוב.';
  if (!price) block('no_price', market === 'US' ? `אין מחיר ל-${ticker} ממקור מוגדר. ${refresh}` : `אין עדיין מקור מחירים ל-${ticker}, ולכן אי אפשר לקנות.`);
  else if (!price.current) block('old_price', `המחיר של ${ticker} אינו מחיר הסגירה האחרון. ${refresh}`);
  if (currency !== 'ILS') {
    if (!rate) block('no_rate', `אין שער דולר ממקור מוגדר. ${refresh}`);
    else if (!rate.current) block('old_rate', `שער הדולר אינו השער האחרון שפורסם. ${refresh}`);
  }

  // The cost model and the policy: the latest one decides
  const [model] = models;
  if (!model) block('no_cost_model', 'לא הוגדר מודל עלויות, ולכן אי אפשר לחשב את העלות.');
  else if (model.status !== 'אושר') block('cost_model_not_approved', 'מודל העלויות עדיין לא אושר.');
  const approved = policies[0]?.status === 'אושר';
  const policy = policies[0]?.policy;
  const readable = approved && isPercent(policy?.max_stock_pct) && isPercent(policy?.max_sector_pct) && Number.isInteger(policy?.max_holdings);
  if (!approved) block('policy_not_approved', 'מדיניות הפיזור עדיין לא אושרה.');
  else if (!readable) block('policy_unreadable', 'מדיניות הפיזור שאושרה חסרה ערכים, ולכן אי אפשר לבדוק את הקנייה מולה.');
  else {
    const stocks = new Set([...held.map((h) => h.stock_id), rec.stock_id]);
    if (stocks.size > policy.max_holdings) block('too_many_holdings', `הקנייה תביא ל-${stocks.size} מניות בתיק, והמדיניות מתירה עד ${policy.max_holdings}.`);
  }

  // The sector: what cannot be verified blocks
  const unsorted = [...(sector ? [] : [ticker]), ...sectorHeld.filter((t) => !t.sector && t.stock !== rec.stock_id).map((t) => t.ticker)];
  if (unsorted.length) block('no_sector', `לא הוגדר ענף ל-${unsorted.join(', ')}, ולכן אי אפשר לבדוק את תקרת הענף.`);
  let sectorOthers = 0; // the value in ILS of the other stocks of this sector
  const unpriced = [];
  for (const t of sectorHeld.filter((t) => sector && t.sector === sector && t.stock !== rec.stock_id)) {
    const latest = describePrice(prices.get(t.stock)[0], t.market, now);
    const exchange = t.currency === 'ILS' ? { rate: 1, current: true } : describeRate(rates[0], now);
    if (latest?.current && exchange?.current) sectorOthers += t.quantity * Number(latest.price) * Number(exchange.rate);
    else unpriced.push(t.ticker);
  }
  if (unpriced.length) block('no_sector_price', `אין מחיר או שער עדכני ל-${unpriced.join(', ')}, ולכן אי אפשר לבדוק את תקרת הענף.`);

  // The amounts, calculated like the database does
  const capital = Number(scopes.find((s) => s.scope === rec.scope)?.initial_capital ?? 0);
  const spent = executions.filter((e) => e.recommendations.scope === rec.scope)
    .reduce((sum, e) => sum + (e.side === 'sell' ? -1 : 1) * Number(e.amount_ils), 0) + costsPaid(executions, rec.scope);
  const cash = Math.round((capital - spent) * 100) / 100;
  let amounts = null;
  let maxQuantity = 0;
  if (price && model && (currency === 'ILS' || rate)) {
    const costs = (q) => tradeCosts(model, { quantity: q, price: price.price, rate: rate?.rate ?? 1, currency });
    const share = Number(price.price) * Number(rate?.rate ?? 1);
    const owned = held.filter((h) => h.stock_id === rec.stock_id && h.scope === rec.scope).reduce((sum, h) => sum + Number(h.quantity), 0);
    const percent = (q) => (owned + q) * share / capital * 100;
    const inStock = traded.get(rec.stock_id)?.quantity ?? 0;
    const sectorPercent = (q) => (sectorOthers + (inStock + q) * share) / capital * 100;
    // The margin is for binary rounding only: exactly at the limit is allowed.
    const overSector = (q) => readable && sectorPercent(q) > policy.max_sector_pct + 1e-9;
    const allowed = (q) => costs(q).total <= cash && (!readable || percent(q) <= policy.max_stock_pct) && !overSector(q);
    maxQuantity = Math.max(0, Math.min(MAX_QUANTITY, Math.floor(cash / share)));
    if (readable) {
      const room = Math.min(Math.floor(policy.max_stock_pct / 100 * capital / share) - owned,
        Math.floor((policy.max_sector_pct / 100 * capital - sectorOthers) / share + 1e-9) - inStock);
      maxQuantity = Math.max(0, Math.min(maxQuantity, room));
    }
    // Only the costs and the rounding are left, so this takes a few steps.
    while (maxQuantity > 0 && !allowed(maxQuantity)) maxQuantity--;

    const { value, fee, conversion, total } = costs(quantity);
    amounts = { share, value, fee, conversion, total, cashLeft: Math.round((cash - total) * 100) / 100, percent: percent(quantity) };
    if (total > cash) block('not_enough_cash', `הקנייה עולה ${ils(total)} כולל עלויות, וב${SCOPE[rec.scope]} פנויים ${ils(cash)}.`, maxQuantity > 0);
    if (readable && amounts.percent > policy.max_stock_pct) {
      block('over_stock_limit', `המניה תהיה ${amounts.percent.toFixed(1)}% מההון של ${SCOPE[rec.scope]}, והמדיניות מתירה עד ${policy.max_stock_pct}%.`, maxQuantity > 0);
    }
    if (sector && overSector(quantity)) {
      block('over_sector_limit', `ענף ה${sector} יהיה ${sectorPercent(quantity).toFixed(1)}% מההון של ${SCOPE[rec.scope]}, והמדיניות מתירה עד ${policy.max_sector_pct}%.`, maxQuantity > 0);
    }
  }

  const reference = Number(rec.reference_price);
  return {
    recommendation: id, quantity, valid: reasons.length === 0, reasons, warnings,
    checkedAt: new Date(now).toISOString(),
    validUntil: new Date(now + CHECK_MINUTES * 60_000).toISOString(),
    price: price && { value: Number(price.price), currency, asOf: price.as_of, source: price.source, current: price.current },
    rate: rate && { value: Number(rate.rate), asOf: rate.as_of, source: rate.source, current: rate.current },
    // What changed since the agents recommended
    reference: price && reference > 0 ? { price: reference, changePct: (Number(price.price) / reference - 1) * 100 } : null,
    amounts, cash, maxQuantity,
    costModel: model ? { feeRate: Number(model.fee_rate), feeMin: Number(model.fee_min_ils), fxCostRate: Number(model.fx_cost_rate), status: model.status } : null,
    maxStockPercent: readable ? policy.max_stock_pct : null
  };
}
