/**
 * Buscador manual: una página de search.list (100 unidades) clasificada con la fórmula nueva.
 * body: { query, categoryId?, pageToken?, save? } — save añade la query a la lista del sector.
 */
import { HttpError, handle, json, nowIso, dayIn, randomId, readJson } from "../../lib/core.js";
import { normalizeText } from "../../lib/classify.js";
import { searchAndEvaluate } from "../../lib/engine.js";
import { approvedMatcher, wsContext } from "../../lib/http.js";

export const onRequestPost = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const body = await readJson(context.request);
  const q = String(body.query || "").trim().slice(0, 200);
  if (!q) throw new HttpError(400, "Escribe qué buscar.");
  const categoryId = String(body.categoryId || "");
  const match = await approvedMatcher(ctx, ws.id);

  let res;
  try {
    res = await searchAndEvaluate(ctx, ws, { query: q, categoryId, pageToken: body.pageToken || null, via: "manual" });
  } finally {
    await ctx.yt.flush();
  }
  const stmts = [[`INSERT INTO query_runs (workspace_id, query_id, query, category_id, day, units, candidates, outliers, pending, created_at)
    VALUES (?, '', ?, ?, ?, ?, ?, ?, ?, ?)`, ws.id, q, categoryId, dayIn(ws.settings.timezone), ctx.yt.spent,
    res.stats.candidates, res.stats.outliers, res.stats.pending, nowIso()]];
  if (body.save) {
    stmts.push([`INSERT OR IGNORE INTO queries (id, workspace_id, query, normalized, category_id, source, created_at)
      VALUES (?, ?, ?, ?, ?, 'manual', ?)`, randomId("q_"), ws.id, q, normalizeText(q), categoryId, nowIso()]);
  }
  await ctx.db.batch(stmts);
  return json({
    ok: true,
    outliers: res.outliers.map((o) => ({ ...o, approved: match(o.title) })).sort((a, b) => b.score - a.score),
    stats: res.stats, nextPageToken: res.nextPageToken, quotaCost: ctx.yt.spent
  });
});
