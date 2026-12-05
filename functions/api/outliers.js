/**
 * Outliers guardados del cliente.
 * GET ?cls=&tag=&category=&via=&days=7&approved=1&q=&limit=&offset=
 */
import { handle, json, addDays, dayIn } from "../../lib/core.js";
import { approvedMatcher, intParam, query, wsContext } from "../../lib/http.js";
import { channelActiveMonths, isHot } from "../../lib/classify.js";
import { tagsList } from "../../lib/engine.js";

export const onRequestGet = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const p = query(context);
  const where = ["o.workspace_id = ?", "o.discarded = 0"];
  const args = [ws.id];
  const days = intParam(p.get("days"), 7, 1, 365);
  where.push("o.day >= ?"); args.push(addDays(dayIn(ws.settings.timezone), -days + 1));
  if (p.get("cls")) { where.push("o.cls = ?"); args.push(p.get("cls")); }
  const tag = p.get("tag");
  if (tag === "nuevo" || tag === "exitos_sueltos") { where.push("o.tags LIKE ?"); args.push(`%,${tag},%`); }
  if (p.get("category")) { where.push("o.category_id = ?"); args.push(p.get("category")); }
  if (p.get("via")) { where.push("o.via = ?"); args.push(p.get("via")); }
  if (p.get("q")) { where.push("v.title LIKE ?"); args.push(`%${p.get("q")}%`); }
  const limit = intParam(p.get("limit"), 100, 1, 300);
  const offset = intParam(p.get("offset"), 0, 0, 100000);

  const [rows, match] = await Promise.all([
    ctx.db.all(
      `SELECT o.*, v.title, v.thumb, v.published_at, v.duration_sec, v.views, v.channel_id, c.title AS channel_title, c.subs, c.published_at AS channel_published, c.first_upload_at AS channel_first_upload,
       (SELECT s.subs FROM channel_snapshots s WHERE s.channel_id = c.id AND s.day <= date('now', '-7 day') ORDER BY s.day DESC LIMIT 1) AS subs_7d,
       (SELECT s.subs FROM channel_snapshots s WHERE s.channel_id = c.id AND s.day <= date('now', '-30 day') ORDER BY s.day DESC LIMIT 1) AS subs_30d
       FROM outliers o JOIN videos v ON v.id = o.video_id JOIN channels c ON c.id = v.channel_id
       WHERE ${where.join(" AND ")} ORDER BY o.day DESC, o.mega DESC, o.score DESC LIMIT ? OFFSET ?`, ...args, limit, offset),
    approvedMatcher(ctx, ws.id)
  ]);
  let outliers = rows.map((r) => ({
    id: r.video_id, title: r.title, thumb: r.thumb, publishedAt: r.published_at, durationSec: r.duration_sec, views: r.views,
    channelId: r.channel_id, channelTitle: r.channel_title, subs: r.subs,
    channelAgeMonths: r.channel_published || r.channel_first_upload
      ? Math.round(channelActiveMonths({ publishedAt: r.channel_published, firstUploadAt: r.channel_first_upload }, Date.now()) * 10) / 10 : null,
    cls: r.cls, tags: [...tagsList(r.tags), ...(isHot({ subs: r.subs, subs7d: r.subs_7d, subs30d: r.subs_30d }, ws.settings.thresholds) ? ["en_racha"] : [])], score: r.score, z: r.z, basis: r.basis, viewsPerSub: r.views_per_sub, mega: !!r.mega,
    via: r.via, query: r.query, categoryId: r.category_id, day: r.day, ideaId: r.idea_id && r.idea_id !== "none" ? r.idea_id : null,
    approved: match(r.title)
  }));
  if (tag === "en_racha") outliers = outliers.filter((o) => o.tags.includes("en_racha"));
  if (p.get("approved") === "1") outliers = outliers.filter((o) => o.approved);
  return json({ ok: true, outliers });
});
