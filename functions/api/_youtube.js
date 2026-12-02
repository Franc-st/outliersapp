/**
 * Núcleo de lógica (oculto en el servidor).
 * Recibe la API key del usuario en cada petición.
 * El historial/cache remoto usa la URL de Sheets enviada por la app o configurada en Cloudflare como respaldo.
 */

const API_BASE = "https://www.googleapis.com/youtube/v3";
const MIN_DIFF = 1000;
const PAGE_SIZE = 50;
const SHORT_MAX = 180;
const MAX_PAGES_PER_ROUND = 2;
const RELATED_PAGES = 2;
const RELATED_TOP = 20;
const RELATED_TTL = 24 * 60 * 60 * 1000;

const DURATION_RANGES = {
  any: [SHORT_MAX + 1, Infinity],
  "3-8": [180, 480], "8-15": [480, 900], "15-30": [900, 1800],
  "30-60": [1800, 3600], "60-120": [3600, 7200], "120+": [7200, Infinity]
};

// --------------------------- helpers ---------------------------

function daysAgoISO(d) { const x = new Date(); x.setDate(x.getDate() - d); return x.toISOString(); }

function resolveDateFilter(value) {
  if (value === "any") return { publishedAfter: null, publishedBefore: null };
  if (value === "1h") {
    const x = new Date();
    x.setHours(x.getHours() - 1);
    return { publishedAfter: x.toISOString(), publishedBefore: null };
  }
  if (value === "older") return { publishedAfter: null, publishedBefore: daysAgoISO(1825) };
  const days = parseInt(value, 10) || 0;
  if (!days) return { publishedAfter: null, publishedBefore: null };
  return { publishedAfter: daysAgoISO(days), publishedBefore: null };
}

function parseISODuration(iso) {
  const m = (iso || "").match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return 0;
  return (parseInt(m[1] || 0) * 3600) + (parseInt(m[2] || 0) * 60) + parseInt(m[3] || 0);
}

function computeRatio(v, s) { return v / Math.max(s, 1); }

function passesLanguage(snippet, langs) {
  const lang = (snippet?.defaultAudioLanguage || snippet?.defaultLanguage || "").toLowerCase().split("-")[0];
  if (lang === "hi") return false;     // excluir Hindi / India
  if (!lang) return true;              // sin etiqueta -> permitido
  return langs.includes(lang);
}

function passesTypeAndDuration(d, contentType, durationRange) {
  if (contentType === "shorts") return d > 0 && d <= SHORT_MAX;
  if (d <= SHORT_MAX) return false;
  const [lo, hi] = DURATION_RANGES[durationRange] || DURATION_RANGES.any;
  return d >= lo && d < hi;
}

async function ytFetch(endpoint, params, apiKey) {
  const url = new URL(`${API_BASE}/${endpoint}`);
  Object.entries({ ...params, key: apiKey }).forEach(([k, v]) => {
    if (v !== null && v !== undefined && v !== "") url.searchParams.set(k, v);
  });
  const res = await fetch(url.toString());
  const data = await res.json();
  if (!res.ok) {
    const reason = data?.error?.errors?.[0]?.reason || data?.error?.message || res.status;
    throw new Error(`YouTube ${endpoint}: ${reason}`);
  }
  return data;
}

async function fetchVideosByIds(ids, part, apiKey) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const d = await ytFetch("videos", { part, id: ids.slice(i, i + 50).join(",") }, apiKey);
    out.push(...(d.items || []));
  }
  return out;
}

async function getChannelSubs(channelIds, apiKey) {
  const map = {};
  for (let i = 0; i < channelIds.length; i += 50) {
    const d = await ytFetch("channels", { part: "statistics", id: channelIds.slice(i, i + 50).join(",") }, apiKey);
    (d.items || []).forEach((ch) => {
      map[ch.id] = ch.statistics?.hiddenSubscriberCount ? -1 : (parseInt(ch.statistics?.subscriberCount, 10) || 0);
    });
  }
  return map;
}

// --------------------------- Sheets (servidor) ---------------------------

async function sheetsGet(sheetsUrl, key) {
  try {
    const u = sheetsUrl + (sheetsUrl.includes("?") ? "&" : "?") + "action=get&key=" + encodeURIComponent(key);
    const r = await fetch(u);
    const d = await r.json();
    if (d && d.ok && d.value) { try { return JSON.parse(d.value); } catch { return null; } }
  } catch { /* degradar */ }
  return null;
}
async function sheetsPost(sheetsUrl, payload) {
  try {
    await fetch(sheetsUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  } catch { /* fire and forget */ }
}

function resolveSheetsUrl(ctx) {
  const headerUrl = String(ctx?.request?.headers?.get("X-History-Sheets-Url") || "").trim();
  return headerUrl || ctx?.env?.HISTORY_SHEETS_URL || "";
}

// --------------------------- núcleo: búsqueda ---------------------------

export async function runSearchRound(body, ctx) {
  const apiKey = body.apiKey;
  const sheetsUrl = resolveSheetsUrl(ctx);
  const contentType = body.contentType === "shorts" ? "shorts" : "videos";
  const durationRange = body.durationRange || "any";
  const langs = Array.isArray(body.langs) && body.langs.length ? body.langs : ["es"];
  const primaryLang = body.primaryLang || langs[0] || "es";
  const primaryRegion = body.primaryRegion || "";
  const minViews = Number(body.minViews) || 0;
  const minSubs = Number(body.minSubs) || 0;
  const maxSubs = Number(body.maxSubs) || 0;
  const df = resolveDateFilter(body.publishedFilter || "any");

  const videoCategoryId = String(body.videoCategoryId || "").trim();
  const maxPages = Math.min(Math.max(parseInt(body.maxPages, 10) || MAX_PAGES_PER_ROUND, 1), MAX_PAGES_PER_ROUND);

  let pageToken = body.pageToken || null;
  let pages = 0, cost = 0, exhausted = false;
  const results = [];

  while (pages < maxPages) {
    pages++;
    const sp = {
      part: "snippet", q: body.query, type: "video", maxResults: PAGE_SIZE, order: "relevance",
      relevanceLanguage: primaryLang, regionCode: primaryRegion,
      publishedAfter: df.publishedAfter, publishedBefore: df.publishedBefore, pageToken,
      videoCategoryId
    };
    if (contentType === "shorts") sp.videoDuration = "short";

    const search = await ytFetch("search", sp, apiKey); cost += 100;
    pageToken = search.nextPageToken || null;
    const items = (search.items || []).filter((it) => it.id?.videoId);
    if (!items.length) { exhausted = !pageToken; break; }

    const ids = items.map((it) => it.id.videoId);
    const videos = await fetchVideosByIds(ids, "snippet,statistics,contentDetails", apiKey);
    cost += Math.ceil(ids.length / 50);

    const channelIds = [...new Set(videos.map((v) => v.snippet?.channelId).filter(Boolean))];
    const subsMap = await getChannelSubs(channelIds, apiKey);
    cost += Math.ceil(channelIds.length / 50);

    for (const v of videos) {
      const views = parseInt(v.statistics?.viewCount, 10);
      const subs = subsMap[v.snippet?.channelId];
      const durationSec = parseISODuration(v.contentDetails?.duration);
      if (Number.isNaN(views) || subs === undefined || subs < 0) continue;
      if (!passesLanguage(v.snippet, langs)) continue;
      if (!passesTypeAndDuration(durationSec, contentType, durationRange)) continue;
      if (views < minViews) continue;
      if (subs < minSubs) continue;
      if (maxSubs > 0 && subs > maxSubs) continue;
      if (views < subs + MIN_DIFF) continue;

      results.push({
        id: v.id, title: v.snippet?.title || "(sin título)",
        channelTitle: v.snippet?.channelTitle || "", publishedAt: v.snippet?.publishedAt,
        thumbnail: v.snippet?.thumbnails?.medium?.url || v.snippet?.thumbnails?.default?.url || "",
        views, subs, diff: views - subs, ratio: computeRatio(views, subs), durationSec,
        categoryId: v.snippet?.categoryId || ""
      });
    }
    if (!pageToken) { exhausted = true; break; }
  }
  if (!pageToken) exhausted = true;

  // Log a Sheets (en segundo plano, no bloquea la respuesta). La corrida diaria pasa skipLog: escribe ella misma en "daily".
  if (sheetsUrl && results.length && !body.skipLog) {
    const logItems = results.map((r) => ({
      id: r.id, title: r.title, channel: r.channelTitle, views: r.views, subs: r.subs,
      ratio: r.ratio.toFixed(2), url: "https://www.youtube.com/watch?v=" + r.id, query: body.query,
      categoryId: r.categoryId
    }));
    const p = sheetsPost(sheetsUrl, { action: "logBatch", items: logItems });
    if (ctx && ctx.waitUntil) ctx.waitUntil(p);
  }

  return { results, nextPageToken: pageToken, exhausted, quotaCost: cost };
}

// --------------------------- sectores (categorías YouTube) ---------------------------

const CATEGORIES_TTL = 30 * 24 * 60 * 60 * 1000;

export async function getCategories(body, ctx) {
  const regionCode = String(body.regionCode || "US").toUpperCase();
  const hl = String(body.hl || "es");
  const sheetsUrl = resolveSheetsUrl(ctx);
  const cacheKey = `cats:${regionCode}:${hl}`;

  if (sheetsUrl) {
    const cached = await sheetsGet(sheetsUrl, cacheKey);
    if (cached) return { categories: cached, quotaCost: 0, cached: true };
  }

  const d = await ytFetch("videoCategories", { part: "snippet", regionCode, hl }, body.apiKey);
  const categories = (d.items || [])
    .filter((c) => c.snippet?.assignable)
    .map((c) => ({ id: c.id, title: c.snippet.title }));

  if (sheetsUrl && categories.length) {
    const p = sheetsPost(sheetsUrl, { action: "set", key: cacheKey, value: JSON.stringify(categories), exp: Date.now() + CATEGORIES_TTL });
    if (ctx?.waitUntil) ctx.waitUntil(p);
  }
  return { categories, quotaCost: 1 };
}

// --------------------------- núcleo: relacionados ---------------------------

export async function runRelated(body, ctx) {
  const apiKey = body.apiKey;
  const sheetsUrl = resolveSheetsUrl(ctx);
  const langs = Array.isArray(body.langs) && body.langs.length ? body.langs : ["es"];
  const primaryLang = body.primaryLang || langs[0] || "es";
  const primaryRegion = body.primaryRegion || "";
  const cacheKey = "rel:" + body.videoId;

  if (sheetsUrl) {
    const cached = await sheetsGet(sheetsUrl, cacheKey);
    if (cached) return { related: cached, quotaCost: 0, cached: true };
  }

  let token = null, pages = 0, cost = 0;
  const ids = [];
  do {
    const s = await ytFetch("search", {
      part: "snippet", q: body.title, type: "video", maxResults: PAGE_SIZE, order: "relevance",
      relevanceLanguage: primaryLang, regionCode: primaryRegion, pageToken: token
    }, apiKey);
    cost += 100;
    token = s.nextPageToken || null;
    (s.items || []).forEach((it) => { if (it.id?.videoId && it.id.videoId !== body.videoId) ids.push(it.id.videoId); });
    pages++;
  } while (token && pages < RELATED_PAGES);

  const uniqueIds = [...new Set(ids)];
  if (!uniqueIds.length) {
    if (sheetsUrl) {
      const p = sheetsPost(sheetsUrl, { action: "set", key: cacheKey, value: JSON.stringify([]), exp: Date.now() + RELATED_TTL });
      if (ctx?.waitUntil) ctx.waitUntil(p);
    }
    return { related: [], quotaCost: cost };
  }

  const list = await fetchVideosByIds(uniqueIds, "snippet,statistics", apiKey);
  cost += Math.ceil(uniqueIds.length / 50);
  const channelIds = [...new Set(list.map((v) => v.snippet?.channelId).filter(Boolean))];
  const subsMap = await getChannelSubs(channelIds, apiKey);
  cost += Math.ceil(channelIds.length / 50);

  const matches = [];
  for (const v of list) {
    const views = parseInt(v.statistics?.viewCount, 10);
    const subs = subsMap[v.snippet?.channelId];
    if (Number.isNaN(views) || subs === undefined || subs < 0) continue;
    if (!passesLanguage(v.snippet, langs)) continue;
    if (views >= subs + MIN_DIFF) matches.push({ id: v.id, title: v.snippet?.title || "", ratio: computeRatio(views, subs) });
  }
  matches.sort((a, b) => b.ratio - a.ratio);
  const top = matches.slice(0, RELATED_TOP);

  if (sheetsUrl) {
    const p = sheetsPost(sheetsUrl, { action: "set", key: cacheKey, value: JSON.stringify(top), exp: Date.now() + RELATED_TTL });
    if (ctx?.waitUntil) ctx.waitUntil(p);
  }
  return { related: top, quotaCost: cost };
}
