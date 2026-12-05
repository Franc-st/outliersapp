/**
 * Ideas diarias: agrupa los outliers del día con Claude y aprende de tus decisiones
 * (aprobar → títulos aprobados; mediano plazo → backlog; nunca → tema bloqueado).
 */
import { DEFAULT_IDEAS_PROMPT, callStructured, claudeKeyFor, fillTemplate } from "./claude.js";
import { addDays, dayIn, nowIso, randomId } from "./core.js";
import { normalizeText, titleToQuery } from "./classify.js";
import { tagsList } from "./engine.js";

const MAX_OUTLIERS = 80;
const SNOWBALL_PER_DAY = 15;

const IDEAS_SCHEMA = {
  type: "object",
  properties: {
    ideas: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          angle: { type: "string" },
          pattern: { type: "string" },
          why_it_works: { type: "string" },
          category_id: { type: "string" },
          source_video_ids: { type: "array", items: { type: "string" } },
          adaptations: { type: "array", items: { type: "string" } }
        },
        required: ["title", "angle", "pattern", "why_it_works", "category_id", "source_video_ids", "adaptations"],
        additionalProperties: false
      }
    }
  },
  required: ["ideas"],
  additionalProperties: false
};

export async function promptContext(ctx, ws) {
  const [approved, blocked] = await Promise.all([
    ctx.db.all("SELECT title FROM approved_titles WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 40", ws.id),
    ctx.db.all("SELECT topic FROM blocked_topics WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100", ws.id)
  ]);
  return {
    aprobados: approved.length ? approved.map((r) => `- ${r.title}`).join("\n") : "(ninguno todavía)",
    bloqueados: blocked.length ? blocked.map((r) => r.topic).join("; ") : "(ninguno)"
  };
}

/** Genera las ideas del día para un workspace. Devuelve { created, outliers }. */
export async function generateIdeas(ctx, ws) {
  const s = ws.settings;
  const today = dayIn(s.timezone);

  const [, rows, recent] = await Promise.all([
    // Backlog de mediano plazo que ya toca revisar vuelve a "nuevas"
    ctx.db.run("UPDATE ideas SET status = 'new', resurfaced = 1, day = ? WHERE workspace_id = ? AND status = 'medium' AND revisit_at <= ?", today, ws.id, today),
    ctx.db.all(
      `SELECT o.video_id, o.cls, o.tags, o.score, o.z, o.basis, o.views_per_sub, o.category_id, v.title, v.views, v.published_at, c.title AS channel, c.subs
       FROM outliers o JOIN videos v ON v.id = o.video_id JOIN channels c ON c.id = v.channel_id
       WHERE o.workspace_id = ? AND o.idea_id IS NULL AND o.discarded = 0 AND o.day >= ?
       ORDER BY o.mega DESC, o.score DESC LIMIT ?`, ws.id, addDays(today, -2), MAX_OUTLIERS),
    ctx.db.all("SELECT title FROM ideas WHERE workspace_id = ? AND day >= ? ORDER BY day DESC LIMIT 150", ws.id, addDays(today, -30))
  ]);
  if (!rows.length) return { created: 0, outliers: 0 };

  const pc = await promptContext(ctx, ws);
  const outliersJson = JSON.stringify(rows.map((r) => ({
    id: r.video_id, title: r.title, cls: r.cls, tags: tagsList(r.tags), score: Math.round(r.score * 10) / 10, views: r.views,
    channel: r.channel, subs: r.subs, category_id: r.category_id, published: String(r.published_at || "").slice(0, 10)
  })));
  const prompt = fillTemplate(s.prompts.ideas?.trim() || DEFAULT_IDEAS_PROMPT, {
    nicho: s.niche || "(sin especificar)", idioma: s.lang, n: s.ideas.perDay, ...pc,
    recientes: recent.length ? recent.map((r) => r.title).join("; ") : "(ninguna)",
    outliers: outliersJson
  });
  const finalPrompt = prompt.includes(outliersJson) ? prompt : `${prompt}\n\nOutliers de hoy (JSON):\n${outliersJson}`;

  const apiKey = await claudeKeyFor(ctx, ws.userId);
  const out = await callStructured(ctx, {
    apiKey, model: s.ideas.model, prompt: finalPrompt, schema: IDEAS_SCHEMA,
    system: "Respondes en el idioma del canal. Solo propones ideas respaldadas por los outliers recibidos."
  });

  const valid = new Map(rows.map((r) => [r.video_id, r]));
  const stmts = [];
  let created = 0;
  for (const idea of (out.ideas || []).slice(0, Math.max(1, s.ideas.perDay))) {
    const sources = (idea.source_video_ids || []).filter((id) => valid.has(id));
    if (!idea.title || !sources.length) continue;
    const id = randomId("idea_");
    const classes = [...new Set(sources.map((v) => valid.get(v).cls))];
    stmts.push([`INSERT INTO ideas (id, workspace_id, day, title, angle, pattern, why, category_id, classes, source_videos, adaptations, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, ws.id, today, idea.title, idea.angle || "", idea.pattern || "", idea.why_it_works || "",
      idea.category_id || valid.get(sources[0]).category_id || "", JSON.stringify(classes), JSON.stringify(sources),
      JSON.stringify((idea.adaptations || []).slice(0, 5)), nowIso()]);
    for (const v of sources) stmts.push(["UPDATE outliers SET idea_id = ? WHERE workspace_id = ? AND video_id = ?", id, ws.id, v]);
    created++;
  }
  // Los outliers revisados sin idea no se vuelven a mandar
  stmts.push([`UPDATE outliers SET idea_id = 'none' WHERE workspace_id = ? AND idea_id IS NULL AND day >= ?`, ws.id, addDays(today, -2)]);

  // Bola de nieve: los mejores títulos del día vuelven a la cola como queries
  for (const r of rows.slice(0, SNOWBALL_PER_DAY)) {
    const q = titleToQuery(r.title);
    if (!q) continue;
    stmts.push([`INSERT OR IGNORE INTO queries (id, workspace_id, query, normalized, category_id, source, created_at)
      VALUES (?, ?, ?, ?, ?, 'snowball', ?)`, randomId("q_"), ws.id, q, normalizeText(q), r.category_id || "", nowIso()]);
  }
  stmts.push(["UPDATE daily_runs SET ideas_at = ? WHERE workspace_id = ? AND day = ?", nowIso(), ws.id, today]);
  await ctx.db.batch(stmts);
  return { created, outliers: rows.length };
}

/** Aplica tu decisión sobre una idea. action: approve | medium | never | reset */
export async function decideIdea(ctx, ws, ideaId, action, topic) {
  const idea = await ctx.db.first("SELECT * FROM ideas WHERE id = ? AND workspace_id = ?", ideaId, ws.id);
  if (!idea) return null;
  const today = dayIn(ws.settings.timezone);
  const stmts = [];
  if (action === "approve") {
    stmts.push(["UPDATE ideas SET status = 'approved', decided_at = ?, revisit_at = NULL WHERE id = ?", nowIso(), ideaId]);
    stmts.push([`INSERT OR IGNORE INTO approved_titles (id, workspace_id, title, normalized, category_id, source, created_at)
      VALUES (?, ?, ?, ?, ?, 'idea', ?)`, randomId("ap_"), ws.id, idea.title, normalizeText(idea.title), idea.category_id, nowIso()]);
  } else if (action === "medium") {
    const revisit = addDays(today, 7 * (ws.settings.ideas.revisitWeeks || 6));
    stmts.push(["UPDATE ideas SET status = 'medium', decided_at = ?, revisit_at = ?, resurfaced = 0 WHERE id = ?", nowIso(), revisit, ideaId]);
  } else if (action === "never") {
    stmts.push(["UPDATE ideas SET status = 'never', decided_at = ?, revisit_at = NULL WHERE id = ?", nowIso(), ideaId]);
    stmts.push(["INSERT INTO blocked_topics (id, workspace_id, topic, idea_id, created_at) VALUES (?, ?, ?, ?, ?)",
      randomId("bt_"), ws.id, String(topic || idea.angle || idea.title).slice(0, 200), ideaId, nowIso()]);
  } else if (action === "reset") {
    stmts.push(["UPDATE ideas SET status = 'new', decided_at = NULL, revisit_at = NULL WHERE id = ?", ideaId]);
    stmts.push(["DELETE FROM blocked_topics WHERE idea_id = ?", ideaId]);
    stmts.push(["DELETE FROM approved_titles WHERE workspace_id = ? AND source = 'idea' AND normalized = ?", ws.id, normalizeText(idea.title)]);
  } else {
    return null;
  }
  await ctx.db.batch(stmts);
  return { ok: true };
}
