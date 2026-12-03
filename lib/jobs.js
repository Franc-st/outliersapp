/**
 * Corrida diaria: planificador + procesador de la cola de trabajos.
 * Lo ejecuta el Worker cron cada 2 min; cada ejecución respeta el límite gratis
 * de 50 subpeticiones (YouTube + D1 + Claude) y termina.
 */
import { Budget, Db, dayIn, hourIn, nowIso } from "./core.js";
import { parseWorkspace } from "./workspace.js";
import { OutOfBudget, OutOfQuota, YouTube } from "./youtube.js";
import { popularAndEvaluate, radarCheck, reclassifyOutliers, resolvePending, searchAndEvaluate } from "./engine.js";
import { generateIdeas } from "./ideas.js";

const SEARCH_COST = 110;     // search (100) + videos + canales + algo de líneas base
const RADAR_COST = 3;        // por canal: subidas (2) + parte de stats
const POPULAR_COST = 30;     // mostPopular (1) + canales + líneas base
const RADAR_BATCH = 12;
const IDEAS_DELAY_MS = 30 * 60 * 1000;
const IDEAS_DEADLINE_MS = 6 * 3600 * 1000;
const MIN_BUDGET_FOR_JOB = 10;

/** Elige queries por prioridad y las reparte por sector (round-robin). */
function pickQueries(rows, n) {
  const buckets = new Map();
  for (const q of rows) {
    const k = q.category_id || "";
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(q);
  }
  const out = [];
  while (out.length < n) {
    let added = false;
    for (const list of buckets.values()) {
      const q = list.shift();
      if (q) { out.push(q); added = true; if (out.length >= n) break; }
    }
    if (!added) break;
  }
  return out;
}

/** Encola el trabajo del día para un workspace. */
export async function planDay(ctx, ws) {
  const s = ws.settings;
  const day = dayIn(s.timezone);
  const yt = new YouTube(ctx, ws.id);
  await yt.init();
  const budget = Math.min(s.daily.budgetUnits > 0 ? s.daily.budgetUnits : Math.floor(yt.totalQuota() * 0.9), yt.remaining());
  const split = s.daily.split;
  const totalPct = Math.max(1, (split.search || 0) + (split.radar || 0) + (split.popular || 0));
  const units = (k) => Math.floor(budget * (split[k] || 0) / totalPct);

  const cats = s.categories;
  const catFilter = cats.length ? `AND (category_id = '' OR category_id IN (${cats.map(() => "?").join(",")}))` : "";
  const [queries, watched] = await Promise.all([
    ctx.db.all(
      `SELECT id, category_id FROM queries WHERE workspace_id = ? AND status = 'active' ${catFilter}
       ORDER BY (runs = 0) DESC, priority DESC, (CAST(hits AS REAL) / MAX(runs, 1)) DESC, COALESCE(last_run_at, '') ASC LIMIT 500`,
      ws.id, ...cats),
    ctx.db.all(
      `SELECT channel_id FROM watched_channels WHERE workspace_id = ? AND active = 1 AND COALESCE(last_checked, '') < ?
       ORDER BY COALESCE(last_outlier_at, '') DESC, outliers DESC LIMIT ?`,
      ws.id, day, Math.floor(units("radar") / RADAR_COST))
  ]);

  const now = nowIso();
  const job = (type, payload, runAfter = now) =>
    ["INSERT INTO jobs (workspace_id, type, payload, run_after, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ws.id, type, JSON.stringify(payload), runAfter, now, now];

  const stmts = [];
  const chosen = pickQueries(queries, Math.floor(units("search") / SEARCH_COST));
  chosen.forEach((q) => stmts.push(job("search", { queryId: q.id })));
  for (let i = 0; i < watched.length; i += RADAR_BATCH) {
    stmts.push(job("radar", { channelIds: watched.slice(i, i + RADAR_BATCH).map((w) => w.channel_id) }));
  }
  const popularCats = (cats.length ? cats : [""]).slice(0, Math.max(0, Math.floor(units("popular") / POPULAR_COST)));
  popularCats.forEach((c) => stmts.push(job("popular", { categoryId: c })));
  stmts.push(job("ideas", {}, new Date(Date.now() + IDEAS_DELAY_MS).toISOString()));
  // Reclasificación pendiente (cambio de reglas) que quedó a medias, por ejemplo por falta de cuota.
  stmts.push([`INSERT INTO jobs (workspace_id, type, payload, run_after, created_at, updated_at)
    SELECT ?, 'reclassify', '{}', ?, ?, ? WHERE EXISTS (SELECT 1 FROM outliers WHERE workspace_id = ? AND needs_reclass = 1)
      AND NOT EXISTS (SELECT 1 FROM jobs WHERE workspace_id = ? AND type = 'reclassify' AND status IN ('queued', 'running'))`,
    ws.id, now, now, now, ws.id, ws.id]);

  const planned = { budget, searches: chosen.length, radarChannels: watched.length, popular: popularCats.length };
  stmts.push(["INSERT OR IGNORE INTO daily_runs (workspace_id, day, budget, planned, started_at) VALUES (?, ?, ?, ?, ?)",
    ws.id, day, budget, JSON.stringify(planned), now]);
  await ctx.db.batch(stmts);
  await yt.flush();
  return planned;
}

/** Reclama el siguiente trabajo listo (una subpetición). */
async function claimJob(db, workspaceId = null) {
  const now = new Date();
  const rows = await db.all(
    `UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = ?1
     WHERE id = (
       SELECT j.id FROM jobs j
       WHERE j.status = 'queued' AND j.run_after <= ?1 AND (?3 IS NULL OR j.workspace_id = ?3)
         AND (j.type <> 'ideas' OR j.run_after <= ?2 OR NOT EXISTS (
           SELECT 1 FROM jobs k WHERE k.workspace_id = j.workspace_id AND k.status IN ('queued', 'running')
             AND k.type IN ('search', 'radar', 'popular', 'baseline', 'reclassify')))
       ORDER BY CASE j.type WHEN 'baseline' THEN 0 WHEN 'ideas' THEN 1 ELSE 2 END, j.id
       LIMIT 1)
     RETURNING *`,
    now.toISOString(), new Date(now.getTime() - IDEAS_DEADLINE_MS).toISOString(), workspaceId);
  return rows[0] || null;
}

async function runJob(ctx, job, ws) {
  const p = JSON.parse(job.payload || "{}");
  switch (job.type) {
    case "search": {
      const q = await ctx.db.first("SELECT * FROM queries WHERE id = ?", p.queryId);
      if (!q || q.status !== "active") return { skipped: true };
      const before = ctx.yt.spent;
      const res = await searchAndEvaluate(ctx, ws, { query: q.query, categoryId: q.category_id });
      const runs = q.runs + 1, hits = q.hits + res.stats.outliers;
      const status = runs >= 3 && hits === 0 ? "done" : q.status;
      await ctx.db.batch([
        ["UPDATE queries SET runs = ?, hits = ?, last_run_at = ?, status = ? WHERE id = ?", runs, hits, nowIso(), status, q.id],
        [`INSERT INTO query_runs (workspace_id, query_id, query, category_id, day, units, candidates, outliers, pending, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, ws.id, q.id, q.query, q.category_id, dayIn(ws.settings.timezone),
          ctx.yt.spent - before, res.stats.candidates, res.stats.outliers, res.stats.pending, nowIso()]
      ]);
      return res.stats;
    }
    case "radar": {
      const ids = p.channelIds || [];
      const res = await radarCheck(ctx, ws, ids);
      const rest = ids.filter((id) => !res.checked.includes(id));
      if (rest.length && rest.length < ids.length) {
        await ctx.db.run("INSERT INTO jobs (workspace_id, type, payload, run_after, created_at, updated_at) VALUES (?, 'radar', ?, ?, ?, ?)",
          ws.id, JSON.stringify({ channelIds: rest }), nowIso(), nowIso(), nowIso());
      } else if (rest.length) {
        throw new OutOfBudget();
      }
      return res.stats;
    }
    case "popular":
      return (await popularAndEvaluate(ctx, ws, { categoryId: p.categoryId || "" })).stats;
    case "baseline": {
      const rows = await ctx.db.all(
        "SELECT * FROM workspaces WHERE id IN (SELECT DISTINCT workspace_id FROM pending WHERE channel_id = ?)", p.channelId);
      const map = new Map(rows.map((r) => [r.id, parseWorkspace(r)]));
      return resolvePending(ctx, map, p.channelId);
    }
    case "ideas":
      return generateIdeas(ctx, ws);
    case "reclassify":
      return reclassifyOutliers(ctx, ws);
    default:
      return { skipped: true };
  }
}

/**
 * Una ejecución del cron. opts.planOnly / opts.workspaceId para pruebas manuales.
 * Devuelve un resumen de lo hecho.
 */
export async function tick(env, opts = {}) {
  const budget = new Budget(opts.maxSubrequests || 45);
  const db = new Db(env.DB, budget);
  const base = { db, env, budget };
  const log = { planned: [], jobs: [], errors: [] };
  const started = Date.now();
  const maxMs = opts.maxMs || 60000;

  // 1. Mantenimiento + planificación (máx. 1 workspace por ejecución)
  const [, wsRows] = await db.batch([
    ["UPDATE jobs SET status = 'queued', updated_at = ? WHERE status = 'running' AND updated_at < ?",
      nowIso(), new Date(Date.now() - 15 * 60000).toISOString()],
    ["SELECT w.*, (SELECT GROUP_CONCAT(day) FROM daily_runs d WHERE d.workspace_id = w.id AND d.day >= date('now', '-2 day')) AS run_days FROM workspaces w"]
  ]);
  const workspaces = new Map();
  for (const r of wsRows.results || []) workspaces.set(r.id, { ws: parseWorkspace(r), runDays: String(r.run_days || "").split(",") });

  for (const { ws, runDays } of workspaces.values()) {
    if (opts.workspaceId && ws.id !== opts.workspaceId) continue;
    const s = ws.settings;
    const day = dayIn(s.timezone);
    const due = opts.forcePlan || (s.daily.enabled && hourIn(s.timezone) >= s.daily.hour);
    if (!due || runDays.includes(day)) continue;
    try {
      log.planned.push({ ws: ws.id, ...(await planDay(base, ws)) });
    } catch (err) {
      log.errors.push({ ws: ws.id, error: String(err.message || err) });
      // Sin keys o sin cuota: se marca el día para no reintentar cada 2 min
      await db.run("INSERT OR IGNORE INTO daily_runs (workspace_id, day, budget, planned, started_at) VALUES (?, ?, 0, ?, ?)",
        ws.id, day, JSON.stringify({ error: String(err.message || err) }), nowIso());
    }
    break;
  }
  if (opts.planOnly) return log;

  // 2. Cola de trabajos
  const yts = new Map();
  while (budget.left() >= MIN_BUDGET_FOR_JOB && Date.now() - started < maxMs) {
    const job = await claimJob(db, opts.workspaceId || null);
    if (!job) break;
    const entry = workspaces.get(job.workspace_id);
    if (!entry) { await db.run("UPDATE jobs SET status = 'failed', last_error = 'workspace borrado' WHERE id = ?", job.id); continue; }
    if (!yts.has(job.workspace_id)) yts.set(job.workspace_id, new YouTube(base, job.workspace_id));
    const ctx = { ...base, yt: yts.get(job.workspace_id) };
    try {
      const result = await runJob(ctx, job, entry.ws);
      await db.run("UPDATE jobs SET status = 'done', last_error = NULL, updated_at = ? WHERE id = ?", nowIso(), job.id);
      log.jobs.push({ id: job.id, type: job.type, result });
    } catch (err) {
      const msg = String(err.message || err);
      if (err instanceof OutOfBudget) {
        await db.batch([["UPDATE jobs SET status = 'queued', attempts = attempts - 1, updated_at = ? WHERE id = ?", nowIso(), job.id]]);
        break;
      }
      const final = err instanceof OutOfQuota || job.attempts >= 3;
      await db.batch([["UPDATE jobs SET status = ?, last_error = ?, run_after = ?, updated_at = ? WHERE id = ?",
        final ? "failed" : "queued", msg.slice(0, 300), new Date(Date.now() + 10 * 60000).toISOString(), nowIso(), job.id]]);
      log.errors.push({ job: job.id, type: job.type, error: msg });
    }
  }
  for (const yt of yts.values()) {
    try { await yt.flush(); } catch (err) { log.errors.push({ flush: String(err.message || err) }); }
  }
  log.subrequests = budget.used;
  return log;
}
