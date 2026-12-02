/**
 * Motor de descubrimiento: trae videos y canales de YouTube, calcula líneas base
 * y guarda los outliers clasificados. Lo usan el buscador manual y el Worker cron.
 */
import { buildBaselineLists, finalize, parseISODuration, precheck, ageMonths } from "./classify.js";
import { dayIn, nowIso, quotaDay } from "./core.js";
import { OutOfBudget, OutOfQuota } from "./youtube.js";

const STATS_TTL_MS = 3 * 86400000;
const BASELINE_TTL_MS = 7 * 86400000;
const WRITE_RESERVE = 3; // subpeticiones que se guardan para escribir resultados

// ---------------------------------------------------------------------------
// Conversión de recursos de la API
// ---------------------------------------------------------------------------

export function toVideo(it) {
  const t = it.snippet?.thumbnails || {};
  return {
    id: it.id,
    channelId: it.snippet?.channelId || "",
    title: it.snippet?.title || "(sin título)",
    thumb: t.medium?.url || t.high?.url || t.default?.url || "",
    publishedAt: it.snippet?.publishedAt || null,
    durationSec: parseISODuration(it.contentDetails?.duration),
    categoryId: it.snippet?.categoryId || "",
    lang: String(it.snippet?.defaultAudioLanguage || it.snippet?.defaultLanguage || "").toLowerCase().split("-")[0],
    views: Number(it.statistics?.viewCount ?? NaN),
    likes: Number(it.statistics?.likeCount || 0),
    comments: Number(it.statistics?.commentCount || 0)
  };
}

function toChannel(it) {
  return {
    id: it.id,
    title: it.snippet?.title || "",
    thumb: it.snippet?.thumbnails?.default?.url || "",
    publishedAt: it.snippet?.publishedAt || null,
    subs: Number(it.statistics?.subscriberCount || 0),
    subsHidden: it.statistics?.hiddenSubscriberCount ? 1 : 0,
    videoCount: Number(it.statistics?.videoCount || 0),
    viewCount: Number(it.statistics?.viewCount || 0),
    uploads: it.contentDetails?.relatedPlaylists?.uploads || null,
    baseline: null,
    baselineAt: null
  };
}

function rowToChannel(r) {
  let baseline = null;
  try { baseline = r.baseline ? JSON.parse(r.baseline) : null; } catch { /* nada */ }
  return {
    id: r.id, title: r.title, thumb: r.thumb, publishedAt: r.published_at, subs: r.subs, subsHidden: r.subs_hidden,
    videoCount: r.video_count, viewCount: r.view_count, uploads: r.uploads, baseline, baselineAt: r.baseline_at, statsAt: r.stats_at
  };
}

const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

// ---------------------------------------------------------------------------
// Lecturas de YouTube
// ---------------------------------------------------------------------------

export async function fetchVideos(yt, ids) {
  const out = [];
  for (const part of chunk([...new Set(ids)], 50)) {
    const d = await yt.call("videos", { part: "snippet,statistics,contentDetails", id: part.join(","), maxResults: 50 });
    out.push(...(d.items || []).map(toVideo));
  }
  return out;
}

async function fetchChannelsApi(yt, ids) {
  const out = [];
  for (const part of chunk([...new Set(ids)], 50)) {
    const d = await yt.call("channels", { part: "snippet,statistics,contentDetails", id: part.join(","), maxResults: 50 });
    out.push(...(d.items || []).map(toChannel));
  }
  return out;
}

/** Últimas 50 subidas con vistas y duración (2 unidades). */
export async function fetchUploads(yt, uploadsPlaylist) {
  const pl = await yt.call("playlistItems", { part: "contentDetails", playlistId: uploadsPlaylist, maxResults: 50 });
  const items = (pl.items || []).map((i) => ({ id: i.contentDetails?.videoId, publishedAt: i.contentDetails?.videoPublishedAt })).filter((i) => i.id);
  if (!items.length) return [];
  const d = await yt.call("videos", { part: "snippet,statistics,contentDetails", id: items.map((i) => i.id).join(","), maxResults: 50 });
  return (d.items || []).map(toVideo);
}

// ---------------------------------------------------------------------------
// Canales: carga desde D1 y refresco en YouTube
// ---------------------------------------------------------------------------

/** Devuelve Map<id, channel>, refrescando de YouTube los que faltan o están viejos. */
export async function loadChannels(ctx, ids, { forceStats = false } = {}) {
  const unique = [...new Set(ids)].filter(Boolean);
  const map = new Map();
  if (!unique.length) return { map, fetched: [] };
  for (const part of chunk(unique, 90)) {
    const rows = await ctx.db.all(`SELECT * FROM channels WHERE id IN (${part.map(() => "?").join(",")})`, ...part);
    rows.forEach((r) => map.set(r.id, rowToChannel(r)));
  }
  const now = Date.now();
  const stale = unique.filter((id) => forceStats || !map.get(id)?.statsAt || now - new Date(map.get(id).statsAt).getTime() > STATS_TTL_MS);
  let fetched = [];
  if (stale.length) {
    fetched = await fetchChannelsApi(ctx.yt, stale);
    for (const c of fetched) {
      const prev = map.get(c.id);
      map.set(c.id, { ...c, baseline: prev?.baseline || null, baselineAt: prev?.baselineAt || null, statsAt: nowIso(), dirty: true });
    }
  }
  return { map, fetched };
}

export const baselineFresh = (ch) => ch.baseline && ch.baselineAt && Date.now() - new Date(ch.baselineAt).getTime() < BASELINE_TTL_MS;

/** Calcula y asigna la línea base de un canal (2 unidades). Devuelve los videos de sus subidas. */
export async function refreshBaseline(ctx, ch, thresholds) {
  if (!ch.uploads) return [];
  const uploads = await fetchUploads(ctx.yt, ch.uploads);
  ch.baseline = buildBaselineLists(uploads, Date.now(), thresholds);
  ch.baselineAt = nowIso();
  ch.dirty = true;
  return uploads;
}

function channelUpsert(c) {
  return [`INSERT INTO channels (id, title, thumb, published_at, subs, subs_hidden, video_count, view_count, uploads, baseline, baseline_at, stats_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET title=excluded.title, thumb=excluded.thumb, published_at=excluded.published_at, subs=excluded.subs,
            subs_hidden=excluded.subs_hidden, video_count=excluded.video_count, view_count=excluded.view_count, uploads=excluded.uploads,
            baseline=COALESCE(excluded.baseline, channels.baseline), baseline_at=COALESCE(excluded.baseline_at, channels.baseline_at),
            stats_at=COALESCE(excluded.stats_at, channels.stats_at)`,
    c.id, c.title, c.thumb, c.publishedAt, c.subs, c.subsHidden, c.videoCount, c.viewCount, c.uploads,
    c.baseline ? JSON.stringify(c.baseline) : null, c.baselineAt, c.statsAt || null];
}

function snapshotStmt(c) {
  return ["INSERT OR REPLACE INTO channel_snapshots (channel_id, day, subs, views, videos) VALUES (?, ?, ?, ?, ?)",
    c.id, quotaDay(), c.subs, c.viewCount, c.videoCount];
}

function videoUpsert(v) {
  return [`INSERT INTO videos (id, channel_id, title, thumb, published_at, duration_sec, category_id, views, likes, comments, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET title=excluded.title, thumb=excluded.thumb, views=excluded.views, likes=excluded.likes,
            comments=excluded.comments, updated_at=excluded.updated_at`,
    v.id, v.channelId, v.title, v.thumb, v.publishedAt, v.durationSec, v.categoryId, v.views, v.likes, v.comments, nowIso()];
}

function outlierUpsert(wsId, v, r, meta, day) {
  return [`INSERT INTO outliers (workspace_id, video_id, cls, score, z, basis, views_per_sub, mega, via, query, category_id, day, first_seen)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(workspace_id, video_id) DO UPDATE SET cls=excluded.cls, score=excluded.score, z=excluded.z, basis=excluded.basis,
            views_per_sub=excluded.views_per_sub, mega=excluded.mega`,
    wsId, v.id, r.cls, r.score, r.z, r.basis, r.viewsPerSub, r.mega ? 1 : 0, meta.via, meta.query || "", meta.categoryId || v.categoryId || "", day, nowIso()];
}

function watchStmt(wsId, chId, r, meta, categoryId) {
  return [`INSERT INTO watched_channels (workspace_id, channel_id, category_id, cls, added_via, outliers, last_outlier_at, created_at)
          VALUES (?, ?, ?, ?, ?, 1, ?, ?)
          ON CONFLICT(workspace_id, channel_id) DO UPDATE SET outliers = watched_channels.outliers + 1, cls = excluded.cls,
            last_outlier_at = excluded.last_outlier_at`,
    wsId, chId, categoryId || "", r.cls, meta.via, nowIso(), nowIso()];
}

function langOk(v, langs) {
  if (!v.lang) return true;
  return langs.includes(v.lang);
}

export function outlierView(v, ch, r) {
  return {
    id: v.id, title: v.title, thumb: v.thumb, publishedAt: v.publishedAt, durationSec: v.durationSec, categoryId: v.categoryId,
    views: v.views, channelId: ch.id, channelTitle: ch.title, subs: ch.subs,
    channelAgeMonths: ch.publishedAt ? Math.round(ageMonths(ch.publishedAt, Date.now()) * 10) / 10 : null,
    cls: r.cls, score: r.score, z: r.z, basis: r.basis, viewsPerSub: r.viewsPerSub, mega: !!r.mega
  };
}

// ---------------------------------------------------------------------------
// Evaluación de candidatos
// ---------------------------------------------------------------------------

/**
 * Clasifica videos ya traídos de la API y guarda resultados.
 * ws: workspace parseado; videos: salida de toVideo; meta: { via, query, categoryId }
 * opts.preloadedChannels: Map opcional (el radar ya trae los canales)
 */
export async function evaluate(ctx, ws, videos, meta, opts = {}) {
  const cfg = ws.settings.thresholds;
  const now = Date.now();
  const day = dayIn(ws.settings.timezone);
  const stats = { candidates: videos.length, outliers: 0, pending: 0, rejected: 0, reasons: {} };
  const outliers = [];
  const writes = [];
  const pendingRows = [];

  const valid = videos.filter((v) => Number.isFinite(v.views) && v.channelId && langOk(v, ws.settings.langs));
  stats.rejected += videos.length - valid.length;

  const channels = opts.preloadedChannels || (await loadChannels(ctx, valid.map((v) => v.channelId))).map;

  const needBaseline = [];
  for (const v of valid) {
    const ch = channels.get(v.channelId);
    const pre = precheck(v, ch, cfg, now, { contentType: ws.settings.contentType });
    if (pre.decision === "reject") { stats.rejected++; stats.reasons[pre.reason] = (stats.reasons[pre.reason] || 0) + 1; continue; }
    if (pre.decision === "outlier") { outliers.push({ v, ch, r: pre }); continue; }
    needBaseline.push({ v, ch, pre });
  }

  // Líneas base: primero las de mayor vistas/subs (más probables), mientras quede presupuesto.
  needBaseline.sort((a, b) => b.pre.viewsPerSub - a.pre.viewsPerSub);
  const refreshed = new Set();
  for (const item of needBaseline) {
    const { ch } = item;
    if (!baselineFresh(ch) && !refreshed.has(ch.id)) {
      if (ctx.budget.left() - WRITE_RESERVE >= 2 && ch.uploads) {
        try {
          await refreshBaseline(ctx, ch, cfg);
          refreshed.add(ch.id);
        } catch (err) {
          if (!(err instanceof OutOfBudget || err instanceof OutOfQuota)) throw err;
        }
      }
    }
    if (baselineFresh(ch)) {
      const r = finalize(item.v, item.pre, ch.baseline, cfg);
      if (r.decision === "outlier") outliers.push({ v: item.v, ch, r });
      else { stats.rejected++; stats.reasons[r.reason.replace(/\(.*\)/, "").trim()] = (stats.reasons[r.reason.replace(/\(.*\)/, "").trim()] || 0) + 1; }
    } else {
      pendingRows.push(item);
    }
  }

  // Escrituras (1 subpetición)
  for (const ch of channels.values()) {
    if (ch.dirty) { writes.push(channelUpsert(ch), snapshotStmt(ch)); ch.dirty = false; }
  }
  for (const { v, ch, r } of outliers) {
    writes.push(videoUpsert(v), outlierUpsert(ws.id, v, r, meta, day), watchStmt(ws.id, ch.id, r, meta, meta.categoryId || v.categoryId));
    writes.push(["DELETE FROM pending WHERE workspace_id = ? AND video_id = ?", ws.id, v.id]);
  }
  for (const { v, ch, pre } of pendingRows) {
    writes.push(videoUpsert(v), [`INSERT OR IGNORE INTO pending (workspace_id, video_id, channel_id, cls, via, query, category_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, ws.id, v.id, ch.id, pre.cls, meta.via, meta.query || "", meta.categoryId || v.categoryId || "", nowIso()]);
  }
  const pendingChannels = [...new Set(pendingRows.map((p) => p.ch.id))];
  for (const chId of pendingChannels) {
    writes.push([`INSERT INTO jobs (workspace_id, type, payload, status, run_after, created_at, updated_at)
      SELECT ?, 'baseline', ?, 'queued', ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM jobs WHERE type = 'baseline' AND status IN ('queued','running') AND payload = ?)`,
      ws.id, JSON.stringify({ channelId: chId }), nowIso(), nowIso(), nowIso(), JSON.stringify({ channelId: chId })]);
  }
  if (writes.length) await ctx.db.batch(writes);

  stats.outliers = outliers.length;
  stats.pending = pendingRows.length;
  return { stats, outliers: outliers.map(({ v, ch, r }) => outlierView(v, ch, r)) };
}

/** Resuelve candidatos pendientes de un canal (job 'baseline'). */
export async function resolvePending(ctx, workspacesById, channelId) {
  const { map } = await loadChannels(ctx, [channelId]);
  const ch = map.get(channelId);
  const pend = await ctx.db.all(
    `SELECT p.*, v.title, v.thumb, v.published_at, v.duration_sec, v.category_id AS vcat, v.views, v.likes, v.comments
     FROM pending p JOIN videos v ON v.id = p.video_id WHERE p.channel_id = ?`, channelId);
  if (!ch || !pend.length) {
    await ctx.db.batch([["DELETE FROM pending WHERE channel_id = ?", channelId]]);
    return { resolved: 0 };
  }
  if (!baselineFresh(ch)) {
    const anyWs = workspacesById.get(pend[0].workspace_id);
    await refreshBaseline(ctx, ch, anyWs?.settings.thresholds);
  }
  const writes = [channelUpsert(ch)];
  let resolved = 0;
  for (const p of pend) {
    const ws = workspacesById.get(p.workspace_id);
    writes.push(["DELETE FROM pending WHERE workspace_id = ? AND video_id = ?", p.workspace_id, p.video_id]);
    if (!ws) continue;
    const v = { id: p.video_id, channelId, title: p.title, thumb: p.thumb, publishedAt: p.published_at, durationSec: p.duration_sec,
      categoryId: p.vcat, views: p.views, likes: p.likes, comments: p.comments };
    const pre = precheck(v, ch, ws.settings.thresholds, Date.now(), { contentType: "both" });
    if (pre.decision !== "needsBaseline") continue;
    const r = finalize(v, pre, ch.baseline, ws.settings.thresholds);
    if (r.decision !== "outlier") continue;
    const meta = { via: p.via, query: p.query, categoryId: p.category_id };
    writes.push(outlierUpsert(ws.id, v, r, meta, dayIn(ws.settings.timezone)), watchStmt(ws.id, ch.id, r, meta, p.category_id));
    resolved++;
  }
  await ctx.db.batch(writes);
  return { resolved };
}

// ---------------------------------------------------------------------------
// Fuentes de descubrimiento
// ---------------------------------------------------------------------------

function publishedAfter(ws) {
  return new Date(Date.now() - ws.settings.thresholds.maxAgeDays * 86400000).toISOString();
}

/** Búsqueda por query (100 unidades + videos + canales + líneas base). */
export async function searchAndEvaluate(ctx, ws, { query, categoryId = "", pageToken = null, via = "search" }) {
  const s = ws.settings;
  const sp = await ctx.yt.call("search", {
    part: "snippet", q: query, type: "video", maxResults: 50, order: "relevance",
    relevanceLanguage: s.lang, regionCode: s.region, videoCategoryId: categoryId,
    publishedAfter: publishedAfter(ws), pageToken,
    videoDuration: s.contentType === "shorts" ? "short" : ""
  }, 100);
  const ids = (sp.items || []).map((i) => i.id?.videoId).filter(Boolean);
  const videos = ids.length ? await fetchVideos(ctx.yt, ids) : [];
  const res = await evaluate(ctx, ws, videos, { via, query, categoryId });
  return { ...res, nextPageToken: sp.nextPageToken || null };
}

/** Populares por categoría y región (1 unidad + canales + líneas base). */
export async function popularAndEvaluate(ctx, ws, { categoryId = "" }) {
  const d = await ctx.yt.call("videos", {
    part: "snippet,statistics,contentDetails", chart: "mostPopular", regionCode: ws.settings.region,
    videoCategoryId: categoryId, maxResults: 50
  });
  const videos = (d.items || []).map(toVideo);
  return evaluate(ctx, ws, videos, { via: "popular", query: "", categoryId });
}

/**
 * Radar: revisa canales vigilados. Por canal: stats (lote) + últimas 50 subidas (2 unidades),
 * que sirven a la vez de línea base y de candidatos.
 */
export async function radarCheck(ctx, ws, channelIds) {
  const { map } = await loadChannels(ctx, channelIds, { forceStats: true });
  const candidates = [];
  const checked = [];
  for (const id of channelIds) {
    const ch = map.get(id);
    if (!ch?.uploads) { checked.push(id); continue; }
    if (ctx.budget.left() - WRITE_RESERVE < 2) break;
    try {
      const uploads = await refreshBaseline(ctx, ch, ws.settings.thresholds);
      candidates.push(...uploads);
      checked.push(id);
    } catch (err) {
      if (err instanceof OutOfBudget || err instanceof OutOfQuota) break;
      throw err;
    }
  }
  const res = await evaluate(ctx, ws, candidates, { via: "radar", query: "", categoryId: "" }, { preloadedChannels: map });
  if (checked.length) {
    await ctx.db.batch(checked.map((id) => ["UPDATE watched_channels SET last_checked = ? WHERE workspace_id = ? AND channel_id = ?", nowIso(), ws.id, id]));
  }
  return { ...res, checked };
}

/** Guarda canales modificados (stats/línea base) en una subpetición. */
export async function saveChannels(ctx, channels) {
  const writes = [];
  for (const ch of channels) {
    if (ch?.dirty) { writes.push(channelUpsert(ch), snapshotStmt(ch)); ch.dirty = false; }
  }
  if (writes.length) await ctx.db.batch(writes);
}
