/** Relacionados: busca el tema de un outlier (su título como query) y clasifica lo que aparece. */
import { HttpError, handle, json, readJson } from "../../lib/core.js";
import { titleToQuery } from "../../lib/classify.js";
import { searchAndEvaluate } from "../../lib/engine.js";
import { approvedMatcher, wsContext } from "../../lib/http.js";

export const onRequestPost = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const body = await readJson(context.request);
  const q = titleToQuery(body.title);
  if (!q) throw new HttpError(400, "Falta el título del video.");
  const match = await approvedMatcher(ctx, ws.id);
  let res;
  try {
    res = await searchAndEvaluate(ctx, ws, { query: q, categoryId: String(body.categoryId || ""), via: "related" });
  } finally {
    await ctx.yt.flush();
  }
  const outliers = res.outliers.filter((o) => o.id !== body.videoId)
    .map((o) => ({ ...o, approved: match(o.title) })).sort((a, b) => b.score - a.score);
  return json({ ok: true, query: q, outliers, stats: res.stats, quotaCost: ctx.yt.spent });
});
