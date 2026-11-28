// Project budgets: a limit per project in tokens or API-equivalent dollars,
// per day or per week. Pure (no clock, no I/O), shared by main and renderer.
//
// A budget: { amount: number > 0, unit: 'tokens' | 'usd', period: 'day' | 'week' }
// Days start at local midnight, weeks on Monday at local midnight.
const UNITS = ['tokens', 'usd'];
const PERIODS = ['day', 'week'];
const MAX_AMOUNT = 1e12;

// A budget from any shape -> a valid budget or null (none / invalid).
function normalizeBudget(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const amount = Number(v.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT) return null;
  if (!UNITS.includes(v.unit) || !PERIODS.includes(v.period)) return null;
  return { amount: v.unit === 'tokens' ? Math.round(amount) || 1 : Math.round(amount * 100) / 100 || 0.01, unit: v.unit, period: v.period };
}

const startOfDay = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const startOfWeek = t => { const d = new Date(startOfDay(t)); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return d.getTime(); };
// When the budget period containing `now` started.
const periodStart = (period, now) => (period === 'week' ? startOfWeek(now) : startOfDay(now));

// Usage per project for both periods from records { ts, project, tokens, cost }.
// -> Map project -> { day: { tokens, cost }, week: { tokens, cost } }
function projectUsage(records, now) {
  const day = startOfDay(now), week = startOfWeek(now);
  const out = new Map();
  for (const r of records) {
    if (r.ts < week || r.ts > now) continue; // today is always inside this week
    let u = out.get(r.project);
    if (!u) { u = { day: { tokens: 0, cost: 0 }, week: { tokens: 0, cost: 0 } }; out.set(r.project, u); }
    if (r.ts >= week) { u.week.tokens += r.tokens; u.week.cost += r.cost; }
    if (r.ts >= day) { u.day.tokens += r.tokens; u.day.cost += r.cost; }
  }
  return out;
}

// One project's budget against its usage ({ day, week } as from projectUsage).
// -> { project, amount, unit, period, used, frac, percent, periodStart }
function budgetStatus(project, budget, usage, now) {
  const b = normalizeBudget(budget);
  if (!b) return null;
  const u = (usage && usage[b.period]) || { tokens: 0, cost: 0 };
  const used = b.unit === 'usd' ? u.cost : u.tokens;
  const frac = used / b.amount;
  return { project, ...b, used, frac, percent: frac * 100, periodStart: periodStart(b.period, now) };
}

// All budgeted projects: budgets { project: budget }, usage Map from projectUsage.
function budgetStatuses(budgets, usage, now) {
  return Object.entries(budgets || {})
    .map(([p, b]) => budgetStatus(p, b, usage.get(p), now))
    .filter(Boolean);
}

module.exports = { UNITS, PERIODS, normalizeBudget, periodStart, projectUsage, budgetStatus, budgetStatuses };
