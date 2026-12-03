/**
 * Ideas del cliente.
 * GET ?view=today|medium|approved|never|day&day=YYYY-MM-DD
 * POST { id, action: approve|medium|never|reset, topic? }
 */
import { HttpError, addDays, dayIn, handle, json, readJson } from "../../../lib/core.js";
import { decideIdea } from "../../../lib/ideas.js";
import { placeholders, query, wsContext } from "../../../lib/http.js";

export const onRequestGet = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const p = query(context);
  const view = p.get("view") || "today";
  const today = dayIn(ws.settings.timezone);
  let where, args, order = "created_at DESC";
  switch (view) {
    case "today": where = "status = 'new'"; args = []; order = "day DESC, resurfaced DESC, created_at"; break;
    case "medium": where = "status = 'medium'"; args = []; order = "revisit_at"; break;
    case "approved": where = "status = 'approved'"; args = []; order = "decided_at DESC"; break;
    case "never": where = "status = 'never'"; args = []; order = "decided_at DESC"; break;
    case "day": where = "day = ? AND status <> 'discarded'"; args = [p.get("day") || today]; break;
    default: throw new HttpError(400, "Vista desconocida.");
  }
  const [rows, days, counts] = await Promise.all([
    ctx.db.all(`SELECT * FROM ideas WHERE workspace_id = ? AND ${where} ORDER BY ${order} LIMIT 200`, ws.id, ...args),
    ctx.db.all("SELECT day, COUNT(*) AS n FROM ideas WHERE workspace_id = ? AND day >= ? AND status <> 'discarded' GROUP BY day ORDER BY day DESC", ws.id, addDays(today, -60)),
    ctx.db.all("SELECT status, COUNT(*) AS n FROM ideas WHERE workspace_id = ? GROUP BY status", ws.id)
  ]);

  const ideas = rows.map((r) => ({
    id: r.id, day: r.day, title: r.title, angle: r.angle, pattern: r.pattern, why: r.why, categoryId: r.category_id,
    classes: safe(r.classes, []), sourceIds: safe(r.source_videos, []), adaptations: safe(r.adaptations, []),
    status: r.status, resurfaced: !!r.resurfaced, revisitAt: r.revisit_at, decidedAt: r.decided_at
  }));

  // Videos fuente (una consulta)
  const ids = [...new Set(ideas.flatMap((i) => i.sourceIds))].slice(0, 90);
  const videos = new Map();
  if (ids.length) {
    const vrows = await ctx.db.all(
      `SELECT v.id, v.title, v.thumb, v.views, v.published_at, c.title AS channel_title, c.subs, o.cls, o.score, o.mega
       FROM videos v JOIN channels c ON c.id = v.channel_id
       LEFT JOIN outliers o ON o.video_id = v.id AND o.workspace_id = ?
       WHERE v.id IN (${placeholders(ids.length)})`, ws.id, ...ids);
    vrows.forEach((v) => videos.set(v.id, {
      id: v.id, title: v.title, thumb: v.thumb, views: v.views, publishedAt: v.published_at,
      channelTitle: v.channel_title, subs: v.subs, cls: v.cls, score: v.score, mega: !!v.mega
    }));
  }
  ideas.forEach((i) => { i.sources = i.sourceIds.map((id) => videos.get(id)).filter(Boolean); });

  return json({ ok: true, view, today, ideas, days, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) });
});

export const onRequestPost = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const body = await readJson(context.request);
  const res = await decideIdea(ctx, ws, String(body.id || ""), String(body.action || ""), body.topic);
  if (!res) throw new HttpError(404, "Idea o acción no válida.");
  return json({ ok: true });
});

function safe(raw, def) {
  try { return JSON.parse(raw || "null") ?? def; } catch { return def; }
}
