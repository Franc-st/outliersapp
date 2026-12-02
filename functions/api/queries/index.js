/**
 * Queries por sector + registro de uso.
 * GET ?category=&status=   → queries agrupadas por sector
 * GET ?runs=1&limit=       → últimas ejecuciones (query_runs)
 * POST { items: [{ query, categoryId }] } | { query, categoryId, source? }
 * PATCH { id, status?, priority? } | { categoryId, status }  (pausar/activar sector entero)
 * DELETE ?id=
 */
import { HttpError, handle, json, nowIso, randomId, readJson } from "../../../lib/core.js";
import { normalizeText } from "../../../lib/classify.js";
import { chunk, intParam, query, wsContext } from "../../../lib/http.js";

const STATUSES = new Set(["active", "paused", "done"]);
const SOURCES = new Set(["manual", "topical_map", "approved", "snowball"]);

export const onRequestGet = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const p = query(context);
  if (p.get("runs") === "1") {
    const rows = await ctx.db.all(
      "SELECT * FROM query_runs WHERE workspace_id = ? ORDER BY id DESC LIMIT ?", ws.id, intParam(p.get("limit"), 200, 1, 1000));
    return json({ ok: true, runs: rows });
  }
  const where = ["workspace_id = ?"];
  const args = [ws.id];
  if (p.has("category")) { where.push("category_id = ?"); args.push(p.get("category")); }
  if (p.get("status")) { where.push("status = ?"); args.push(p.get("status")); }
  const rows = await ctx.db.all(
    `SELECT id, query, category_id, source, status, priority, runs, hits, last_run_at, created_at FROM queries
     WHERE ${where.join(" AND ")} ORDER BY category_id, status, priority DESC, hits DESC, created_at DESC LIMIT 3000`, ...args);
  const sectors = {};
  for (const r of rows) {
    const s = (sectors[r.category_id] ||= { categoryId: r.category_id, total: 0, active: 0, paused: 0, done: 0, runs: 0, hits: 0, queries: [] });
    s.total++; s[r.status] = (s[r.status] || 0) + 1; s.runs += r.runs; s.hits += r.hits;
    s.queries.push({
      id: r.id, query: r.query, source: r.source, status: r.status, priority: r.priority,
      runs: r.runs, hits: r.hits, lastRunAt: r.last_run_at, createdAt: r.created_at
    });
  }
  return json({ ok: true, sectors: Object.values(sectors) });
});

export const onRequestPost = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const body = await readJson(context.request);
  const items = (Array.isArray(body.items) ? body.items : [body])
    .map((i) => ({ query: String(i.query || "").trim().slice(0, 200), categoryId: String(i.categoryId ?? body.categoryId ?? "") }))
    .filter((i) => i.query);
  if (!items.length) throw new HttpError(400, "No hay queries que añadir.");
  if (items.length > 2000) throw new HttpError(400, "Máximo 2.000 queries por vez.");
  const source = SOURCES.has(body.source) ? body.source : "manual";
  const now = nowIso();
  let added = 0;
  for (const part of chunk(items, 400)) {
    const res = await ctx.db.batch(part.map((i) => [
      `INSERT OR IGNORE INTO queries (id, workspace_id, query, normalized, category_id, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      randomId("q_"), ws.id, i.query, normalizeText(i.query), i.categoryId, source, now]));
    added += res.reduce((s, r) => s + (r.meta?.changes || 0), 0);
  }
  return json({ ok: true, added, received: items.length });
});

export const onRequestPatch = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const body = await readJson(context.request);
  if (body.status !== undefined && !STATUSES.has(body.status)) throw new HttpError(400, "Estado no válido.");
  if (body.id) {
    const row = await ctx.db.first("SELECT * FROM queries WHERE id = ? AND workspace_id = ?", body.id, ws.id);
    if (!row) throw new HttpError(404, "Query no encontrada.");
    const priority = body.priority !== undefined ? intParam(body.priority, row.priority, -10, 10) : row.priority;
    await ctx.db.run("UPDATE queries SET status = ?, priority = ? WHERE id = ?", body.status || row.status, priority, row.id);
  } else if (body.categoryId !== undefined && body.status) {
    // Sector entero: no reactiva las "done" (agotadas) salvo que se pida explícitamente
    await ctx.db.run(
      `UPDATE queries SET status = ? WHERE workspace_id = ? AND category_id = ? AND (status <> 'done' OR ?)`,
      body.status, ws.id, String(body.categoryId), body.includeDone ? 1 : 0);
  } else {
    throw new HttpError(400, "Falta id o categoryId.");
  }
  return json({ ok: true });
});

export const onRequestDelete = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  await ctx.db.run("DELETE FROM queries WHERE workspace_id = ? AND id = ?", ws.id, query(context).get("id"));
  return json({ ok: true });
});
