/**
 * Experimento: la fórmula vieja (vistas ≥ subs + 1000) contra la nueva (línea base del canal).
 * body: { ids: ["videoId" | URL, …] } — hasta 25 por petición; el navegador manda lotes.
 * No guarda outliers: solo cachea canales y líneas base.
 */
import { HttpError, handle, json, readJson } from "../../lib/core.js";
import { finalize, precheck } from "../../lib/classify.js";
import { baselineFresh, fetchVideos, loadChannels, refreshBaseline, saveChannels } from "../../lib/engine.js";
import { OutOfBudget, OutOfQuota } from "../../lib/youtube.js";
import { videoIdFrom, wsContext } from "../../lib/http.js";

const MAX_IDS = 25;
const OLD_MIN_DIFF = 1000;

export const onRequestPost = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const body = await readJson(context.request);
  const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(videoIdFrom).filter(Boolean))];
  if (!ids.length) throw new HttpError(400, "Pega IDs o URLs de videos.");
  if (ids.length > MAX_IDS) throw new HttpError(400, `Máximo ${MAX_IDS} videos por lote.`);
  const cfg = ws.settings.thresholds;

  const rows = [];
  try {
    const videos = await fetchVideos(ctx.yt, ids);
    const { map } = await loadChannels(ctx, videos.map((v) => v.channelId));
    const now = Date.now();
    for (const v of videos) {
      const ch = map.get(v.channelId);
      const subs = ch?.subs ?? null;
      const old = { outlier: subs != null && v.views >= subs + OLD_MIN_DIFF, ratio: subs ? Math.round((v.views / subs) * 10) / 10 : null };
      let neu;
      const pre = precheck(v, ch, cfg, now, { contentType: "both" });
      if (pre.decision === "reject") neu = { decision: "reject", reason: pre.reason };
      else if (pre.decision === "outlier") neu = { decision: "outlier", cls: pre.cls, score: pre.score, basis: pre.basis };
      else {
        if (!baselineFresh(ch) && ch.uploads && ctx.budget.left() >= 4) {
          try { await refreshBaseline(ctx, ch, cfg); } catch (err) { if (!(err instanceof OutOfBudget || err instanceof OutOfQuota)) throw err; }
        }
        if (!baselineFresh(ch)) neu = { decision: "skipped", reason: "sin presupuesto para la línea base; reintenta este video" };
        else {
          const r = finalize(v, pre, ch, cfg, now);
          neu = r.decision === "outlier"
            ? { decision: "outlier", cls: r.cls, score: r.score, z: r.z, basis: r.basis, median: r.median, mega: r.mega }
            : { decision: "reject", reason: r.reason, cls: pre.cls };
        }
      }
      rows.push({
        id: v.id, title: v.title, thumb: v.thumb, views: v.views, publishedAt: v.publishedAt, durationSec: v.durationSec,
        channelTitle: ch?.title || "", subs, channelPublishedAt: ch?.firstUploadAt || ch?.publishedAt || null, old, new: neu
      });
    }
    await saveChannels(ctx, map.values());
  } finally {
    await ctx.yt.flush();
  }
  const missing = ids.filter((id) => !rows.some((r) => r.id === id));
  const summary = {
    total: rows.length,
    oldOutliers: rows.filter((r) => r.old.outlier).length,
    newOutliers: rows.filter((r) => r.new.decision === "outlier").length,
    falsePositives: rows.filter((r) => r.old.outlier && r.new.decision === "reject").length,
    newOnly: rows.filter((r) => !r.old.outlier && r.new.decision === "outlier").length,
    skipped: rows.filter((r) => r.new.decision === "skipped").length
  };
  return json({ ok: true, rows, missing, summary, quotaCost: ctx.yt.spent });
});
