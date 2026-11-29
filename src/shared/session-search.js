// Session search: filters and sorts every session in the store. Pure (no clock,
// no I/O): the same records and query always give the same list.
//
// A query: { text, project, model, tool, from, to, sort, dir, limit }
//   text        words that must all appear (see haystack)
//   project, model (display name), tool (provider id): exact, '' = any
//   from, to    local days 'YYYY-MM-DD', both included, '' = open
//   sort        'last' | 'tokens' | 'cost' | 'duration', dir 'desc' | 'asc'
// A session matches when at least one of its responses passes the project,
// model and date filters together. Its numbers are always those of the whole
// session (what the store keeps of it), the same as in its details.
const { pad, hhmm } = require('./clock');

const SORTS = ['last', 'tokens', 'cost', 'duration'];
const PAGE = 100;
const DEFAULT_QUERY = { text: '', project: '', model: '', tool: '', from: '', to: '', sort: 'last', dir: 'desc' };

const dayText = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const timeText = t => `${dayText(t)} ${hhmm(t)}`;

// Midnight of a local day 'YYYY-MM-DD' (plus some days), or null when it isn't one.
function dayStart(day, plus = 0) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  if (dayText(new Date(+m[1], m[2] - 1, +m[3])) !== day) return null; // e.g. 02-31
  return new Date(+m[1], m[2] - 1, +m[3] + plus).getTime(); // by the calendar: days around a clock change aren't 24 h
}

// A query from any shape (it comes over IPC) -> a valid one.
function normalizeQuery(q) {
  const raw = q && typeof q === 'object' ? q : {};
  const out = {};
  for (const k of ['text', 'project', 'model', 'tool', 'from', 'to']) out[k] = typeof raw[k] === 'string' ? raw[k] : '';
  out.sort = SORTS.includes(raw.sort) ? raw.sort : 'last';
  out.dir = raw.dir === 'asc' ? 'asc' : 'desc';
  out.limit = Number.isInteger(raw.limit) && raw.limit > 0 ? raw.limit : PAGE;
  return out;
}

// What the text box looks in: a session's projects and times, and its title
// where there is one (Cursor only; it is kept as the session's last action).
const haystack = row => [row.title, ...row.projects, timeText(row.start), timeText(row.end)].join('\n').toLowerCase();

// records: the store's; sessions: iterable of the store's sessions.
// opts: { hidden: Set of provider ids left out, countCacheReads, displayName }
// -> { rows (at most limit), total, projects, models, tools }: the last three
// are the choices for the filters, from all sessions.
function searchSessions(records, sessions, query, { hidden = new Set(), countCacheReads = true, displayName = m => m || 'unknown' } = {}) {
  const q = normalizeQuery(query);
  const from = dayStart(q.from), to = dayStart(q.to, 1);
  const names = new Map(); // model id -> shown name
  const nameOf = id => { if (!names.has(id)) names.set(id, displayName(id)); return names.get(id); };
  const passes = (row, project, model, ts) =>
    (!q.project || project === q.project || row.project === q.project) && (!q.model || model === q.model) &&
    (from == null || ts >= from) && (to == null || ts < to);

  const bySid = new Map();
  for (const s of sessions) {
    if (hidden.has(s.provider)) continue;
    bySid.set(s.sid, {
      sid: s.sid, tool: s.provider, app: s.app, project: s.project, model: nameOf(s.model),
      title: s.provider === 'cursor' ? s.lastAction || '' : '',
      lastTs: s.lastTs, start: Infinity, end: -Infinity, tokens: 0, cost: 0, responses: 0,
      projectSet: new Set([s.project]), modelSet: new Set(), match: false
    });
  }
  for (const r of records) {
    const row = bySid.get(r.sid);
    if (!row) continue;
    const model = nameOf(r.model);
    row.start = Math.min(row.start, r.ts);
    row.end = Math.max(row.end, r.ts);
    row.tokens += countCacheReads ? r.total : r.total - (r.cr || 0);
    row.cost += r.cost;
    row.responses++;
    row.projectSet.add(r.project);
    row.modelSet.add(model);
    if (!row.match && passes(row, r.project, model, r.ts)) row.match = true;
  }

  const projects = new Set(), models = new Set(), tools = new Set();
  const words = q.text.toLowerCase().split(/\s+/).filter(Boolean);
  const found = [];
  for (const { projectSet, modelSet, match, lastTs, ...row } of bySid.values()) {
    let ok = match;
    if (!row.responses) { // known, but without responses of its own in the store
      row.start = row.end = lastTs;
      modelSet.add(row.model);
      ok = passes(row, row.project, row.model, lastTs);
    }
    row.duration = row.end - row.start;
    row.projects = [...projectSet].filter(Boolean);
    row.models = [...modelSet];
    for (const p of row.projects) projects.add(p);
    for (const m of row.models) models.add(m);
    tools.add(row.tool);
    if (!ok || (q.tool && row.tool !== q.tool)) continue;
    if (words.length) { const h = haystack(row); if (!words.every(w => h.includes(w))) continue; }
    found.push(row);
  }

  const key = q.sort === 'last' ? 'end' : q.sort;
  const sign = q.dir === 'asc' ? 1 : -1;
  // equal values: the newest first, then by id, so rows don't swap places
  found.sort((a, b) => sign * (a[key] - b[key]) || b.end - a.end || (a.sid < b.sid ? -1 : 1));
  const list = set => [...set].sort((a, b) => a.localeCompare(b));
  return { rows: found.slice(0, q.limit), total: found.length, projects: list(projects), models: list(models), tools: list(tools) };
}

module.exports = { SORTS, PAGE, DEFAULT_QUERY, dayStart, timeText, normalizeQuery, searchSessions };
