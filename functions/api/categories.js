/** Sectores = categorías de YouTube de la región del cliente (caché 30 días en D1). */
import { handle, json, nowIso } from "../../lib/core.js";
import { wsContext } from "../../lib/http.js";

const TTL_MS = 30 * 86400000;

export const onRequestGet = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const region = ws.settings.region.toUpperCase();
  const hl = ws.settings.lang;
  const cached = await ctx.db.first("SELECT data, updated_at FROM categories_cache WHERE region = ? AND hl = ?", region, hl);
  if (cached && Date.now() - new Date(cached.updated_at).getTime() < TTL_MS) {
    return json({ ok: true, categories: JSON.parse(cached.data), cached: true });
  }
  const d = await ctx.yt.call("videoCategories", { part: "snippet", regionCode: region, hl });
  const categories = (d.items || []).filter((c) => c.snippet?.assignable).map((c) => ({ id: c.id, title: c.snippet.title }));
  await ctx.db.batch([
    ["INSERT OR REPLACE INTO categories_cache (region, hl, data, updated_at) VALUES (?, ?, ?, ?)", region, hl, JSON.stringify(categories), nowIso()]
  ]);
  await ctx.yt.flush();
  return json({ ok: true, categories, cached: false });
});
