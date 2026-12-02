/**
 * Base de títulos aprobados del cliente.
 * GET ?q=&category=&limit=&offset=
 * POST { items: [{ title, categoryId? }] | text, categoryId?, asQueries? }
 * DELETE ?id=  |  ?all=1
 */
import { HttpError, handle, json, nowIso, randomId, readJson } from "../../lib/core.js";
import { normalizeText, titleToQuery } from "../../lib/classify.js";
import { chunk, intParam, query, wsContext } from "../../lib/http.js";

const MAX_IMPORT = 5000;

export const onRequestGet = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const p = query(context);
  const where = ["workspace_id = ?"];
  const args = [ws.id];
  if (p.get("q")) { where.push("title LIKE ?"); args.push(`%${p.get("q")}%`); }
  if (p.get("category")) { where.push("category_id = ?"); args.push(p.get("category")); }
  const limit = intParam(p.get("limit"), 100, 1, 500);
  const offset = intParam(p.get("offset"), 0, 0, 1000000);
  const [rows, total] = await ctx.db.batch([
    [`SELECT id, title, category_id, source, created_at FROM approved_titles WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT ? OFFSET ?`, ...args, limit, offset],
    [`SELECT COUNT(*) AS n FROM approved_titles WHERE ${where.join(" AND ")}`, ...args]
  ]);
  return json({
    ok: true, total: total.results?.[0]?.n || 0,
    titles: (rows.results || []).map((r) => ({ id: r.id, title: r.title, categoryId: r.category_id, source: r.source, createdAt: r.created_at }))
  });
});

export const onRequestPost = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const body = await readJson(context.request);
  const defCat = String(body.categoryId || "");
  let items = Array.isArray(body.items) ? body.items : String(body.text || "").split(/\r?\n/).map((title) => ({ title }));
  const seen = new Set();
  items = items
    .map((i) => ({ title: String(i.title || "").trim().slice(0, 300), categoryId: String(i.categoryId || defCat) }))
    .filter((i) => i.title && !seen.has(normalizeText(i.title)) && seen.add(normalizeText(i.title)));
  if (!items.length) throw new HttpError(400, "No hay títulos que importar.");
  if (items.length > MAX_IMPORT) throw new HttpError(400, `Máximo ${MAX_IMPORT} títulos por importación.`);

  const now = nowIso();
  const stmts = [];
  for (const i of items) {
    stmts.push([`INSERT OR IGNORE INTO approved_titles (id, workspace_id, title, normalized, category_id, source, created_at)
      VALUES (?, ?, ?, ?, ?, 'import', ?)`, randomId("ap_"), ws.id, i.title, normalizeText(i.title), i.categoryId, now]);
    if (body.asQueries) {
      const q = titleToQuery(i.title);
      if (q) stmts.push([`INSERT OR IGNORE INTO queries (id, workspace_id, query, normalized, category_id, source, created_at)
        VALUES (?, ?, ?, ?, ?, 'approved', ?)`, randomId("q_"), ws.id, q, normalizeText(q), i.categoryId, now]);
    }
  }
  let added = 0;
  for (const part of chunk(stmts, 400)) {
    const res = await ctx.db.batch(part);
    added += res.reduce((s, r, idx) => s + (part[idx][0].includes("approved_titles") ? (r.meta?.changes || 0) : 0), 0);
  }
  return json({ ok: true, received: items.length, added });
});

export const onRequestDelete = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const p = query(context);
  if (p.get("all") === "1") await ctx.db.run("DELETE FROM approved_titles WHERE workspace_id = ?", ws.id);
  else await ctx.db.run("DELETE FROM approved_titles WHERE workspace_id = ? AND id = ?", ws.id, p.get("id"));
  return json({ ok: true });
});
