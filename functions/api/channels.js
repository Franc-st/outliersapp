/**
 * Radar: canales vigilados del cliente.
 * GET ?cls=&category=&active=1
 * POST { channel: "UC…" | "@handle" | URL, categoryId? }
 * PATCH { channelId, active?, categoryId? }
 * DELETE ?channelId=
 */
import { HttpError, handle, json, nowIso, readJson } from "../../lib/core.js";
import { channelActiveMonths, isHot } from "../../lib/classify.js";
import { loadChannels, saveChannels } from "../../lib/engine.js";
import { intParam, query, wsContext } from "../../lib/http.js";

export const onRequestGet = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const p = query(context);
  const where = ["w.workspace_id = ?"];
  const args = [ws.id];
  if (p.get("cls")) { where.push("w.cls = ?"); args.push(p.get("cls")); }
  if (p.has("category")) { where.push("w.category_id = ?"); args.push(p.get("category")); }
  if (p.get("active") === "1") where.push("w.active = 1");
  const rows = await ctx.db.all(
    `SELECT w.*, c.title, c.thumb, c.subs, c.published_at, c.first_upload_at, c.video_count,
       (SELECT s.subs FROM channel_snapshots s WHERE s.channel_id = c.id AND s.day <= date('now', '-7 day') ORDER BY s.day DESC LIMIT 1) AS subs_7d,
       (SELECT s.subs FROM channel_snapshots s WHERE s.channel_id = c.id AND s.day <= date('now', '-30 day') ORDER BY s.day DESC LIMIT 1) AS subs_30d
     FROM watched_channels w LEFT JOIN channels c ON c.id = w.channel_id
     WHERE ${where.join(" AND ")} ORDER BY COALESCE(w.last_outlier_at, '') DESC, w.outliers DESC LIMIT ?`,
    ...args, intParam(p.get("limit"), 500, 1, 2000));
  const cfg = ws.settings.thresholds;
  let channels = rows.map((r) => ({
    id: r.channel_id, title: r.title, thumb: r.thumb, subs: r.subs, videoCount: r.video_count,
    ageMonths: r.published_at || r.first_upload_at
      ? Math.round(channelActiveMonths({ publishedAt: r.published_at, firstUploadAt: r.first_upload_at }, Date.now()) * 10) / 10 : null,
    growth7d: r.subs_7d != null && r.subs != null ? r.subs - r.subs_7d : null,
    growth30d: r.subs_30d != null && r.subs != null ? r.subs - r.subs_30d : null,
    hot: isHot({ subs: r.subs, subs7d: r.subs_7d, subs30d: r.subs_30d }, cfg),
    categoryId: r.category_id, cls: r.cls, addedVia: r.added_via, active: !!r.active, outliers: r.outliers,
    lastChecked: r.last_checked, lastOutlierAt: r.last_outlier_at
  }));
  if (p.get("hot") === "1") channels = channels.filter((c) => c.hot);
  channels.sort((a, b) => Number(b.hot) - Number(a.hot));
  return json({ ok: true, channels, hotCount: channels.filter((c) => c.hot).length });
});

async function resolveChannelId(ctx, input) {
  const s = String(input || "").trim();
  const direct = s.match(/(UC[\w-]{22})/);
  if (direct) return direct[1];
  const handle = s.match(/@([\w.-]+)/)?.[1];
  if (!handle) throw new HttpError(400, "Pega el ID (UC…), el @handle o la URL del canal.");
  const d = await ctx.yt.call("channels", { part: "id", forHandle: `@${handle}` });
  const id = d.items?.[0]?.id;
  if (!id) throw new HttpError(404, `No encontré el canal @${handle}.`);
  return id;
}

export const onRequestPost = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const body = await readJson(context.request);
  try {
    const id = await resolveChannelId(ctx, body.channel);
    const { map } = await loadChannels(ctx, [id]);
    const ch = map.get(id);
    if (!ch) throw new HttpError(404, "Canal no encontrado.");
    await saveChannels(ctx, [ch]);
    await ctx.db.run(
      `INSERT INTO watched_channels (workspace_id, channel_id, category_id, cls, added_via, outliers, created_at)
       VALUES (?, ?, ?, '', 'manual', 0, ?) ON CONFLICT(workspace_id, channel_id) DO UPDATE SET active = 1`,
      ws.id, id, String(body.categoryId || ""), nowIso());
    // Añadirlo a mano lo saca de la lista de bloqueados.
    if (ws.settings.blockedChannels.some((c) => c.id === id)) {
      const settings = { ...ws.settings, blockedChannels: ws.settings.blockedChannels.filter((c) => c.id !== id) };
      await ctx.db.run("UPDATE workspaces SET settings = ? WHERE id = ?", JSON.stringify(settings), ws.id);
    }
    return json({ ok: true, channel: { id, title: ch.title, subs: ch.subs } });
  } finally {
    await ctx.yt.flush();
  }
});

export const onRequestPatch = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const body = await readJson(context.request);
  const row = await ctx.db.first("SELECT * FROM watched_channels WHERE workspace_id = ? AND channel_id = ?", ws.id, body.channelId);
  if (!row) throw new HttpError(404, "Canal no vigilado.");
  await ctx.db.run("UPDATE watched_channels SET active = ?, category_id = ? WHERE workspace_id = ? AND channel_id = ?",
    typeof body.active === "boolean" ? (body.active ? 1 : 0) : row.active,
    typeof body.categoryId === "string" ? body.categoryId : row.category_id, ws.id, row.channel_id);
  return json({ ok: true });
});

export const onRequestDelete = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  await ctx.db.run("DELETE FROM watched_channels WHERE workspace_id = ? AND channel_id = ?", ws.id, query(context).get("channelId"));
  return json({ ok: true });
});
