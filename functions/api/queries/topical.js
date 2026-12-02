/**
 * Topical map con Claude → queries del sector.
 * body: { categoryId, categoryTitle, seed?, n?, enqueue?, preview? }
 * preview=true devuelve solo el prompt final (sin llamar a Claude).
 */
import { handle, json, nowIso, randomId, readJson } from "../../../lib/core.js";
import { DEFAULT_TOPICAL_PROMPT, callStructured, claudeKeyFor, fillTemplate } from "../../../lib/claude.js";
import { normalizeText } from "../../../lib/classify.js";
import { intParam, wsContext } from "../../../lib/http.js";

const SCHEMA = {
  type: "object",
  properties: {
    queries: {
      type: "array",
      items: {
        type: "object",
        properties: { query: { type: "string" }, subtopic: { type: "string" } },
        required: ["query", "subtopic"],
        additionalProperties: false
      }
    }
  },
  required: ["queries"],
  additionalProperties: false
};

export const onRequestPost = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const body = await readJson(context.request);
  const s = ws.settings;
  const categoryId = String(body.categoryId || "");
  const n = intParam(body.n, 30, 5, 100);

  const [examples, blocked] = await Promise.all([
    ctx.db.all(
      `SELECT title FROM approved_titles WHERE workspace_id = ? AND (category_id = ? OR ? = '') ORDER BY created_at DESC LIMIT 30`,
      ws.id, categoryId, categoryId),
    ctx.db.all("SELECT topic FROM blocked_topics WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100", ws.id)
  ]);
  const prompt = fillTemplate(s.prompts.topical?.trim() || DEFAULT_TOPICAL_PROMPT, {
    sector: body.categoryTitle || "general",
    idioma: s.lang,
    nicho: s.niche || "(sin especificar)",
    semilla: String(body.seed || "").trim() || "(ninguna)",
    ejemplos: examples.length ? examples.map((r) => `- ${r.title}`).join("\n") : "(ninguno todavía)",
    bloqueados: blocked.length ? blocked.map((r) => r.topic).join("; ") : "(ninguno)",
    n
  });
  if (body.preview) return json({ ok: true, prompt });

  const out = await callStructured(ctx, {
    apiKey: await claudeKeyFor(ctx, ws.userId), model: s.ideas.model, prompt, schema: SCHEMA,
    system: "Eres un estratega SEO de YouTube. Devuelves búsquedas reales, cortas y variadas."
  });
  const queries = (out.queries || [])
    .map((q) => ({ query: String(q.query || "").trim().slice(0, 200), subtopic: String(q.subtopic || "").trim() }))
    .filter((q) => q.query);

  let added = 0;
  if (body.enqueue !== false && queries.length) {
    const now = nowIso();
    const res = await ctx.db.batch(queries.map((q) => [
      `INSERT OR IGNORE INTO queries (id, workspace_id, query, normalized, category_id, source, created_at) VALUES (?, ?, ?, ?, ?, 'topical_map', ?)`,
      randomId("q_"), ws.id, q.query, normalizeText(q.query), categoryId, now]));
    added = res.reduce((sum, r) => sum + (r.meta?.changes || 0), 0);
  }
  return json({ ok: true, queries, added });
});
