/**
 * Reglas de negocio de Outliersapp: línea base del canal y clasificación de outliers.
 * Funciones puras (sin red ni base de datos) para poder testearlas con `node --test`.
 */

export const SHORT_MAX_SEC = 180;
const DAY_MS = 86400000;
const MONTH_DAYS = 30.44;
const MAD_FLOOR = 0.1; // evita z infinitos en canales con vistas casi idénticas

export const DEFAULT_THRESHOLDS = {
  monetization: 1000,         // umbral de monetización (subs)
  emergentMinViews: 200000,   // vistas mínimas para "emergente"
  newMaxSubs: 50000,          // tope de subs para "nuevo monetizado"
  newMaxAgeMonths: 12,        // antigüedad máxima del canal para "nuevo monetizado"
  minScore: 3,                // vistas / mediana del canal
  minZ: 2.5,                  // z robusto sobre ln(vistas)
  megaScore: 10,
  minBaselineVideos: 10,      // videos necesarios para confiar en la línea base
  fallbackRatio: 3,           // respaldo vistas/subs cuando no hay línea base suficiente
  consolidatedMinViewsPerSub: 1, // consolidado: debe superar a su propia audiencia
  minAgeDays: 7,
  maxAgeDays: 180,
  baselineSize: 30
};

export const CLASS_LABELS = {
  emergente: "Emergente",
  nuevo_monetizado: "Nuevo monetizado",
  consolidado: "Consolidado"
};

export function withDefaults(t) {
  const out = { ...DEFAULT_THRESHOLDS };
  for (const [k, v] of Object.entries(t || {})) {
    const n = Number(v);
    if (k in out && Number.isFinite(n)) out[k] = n;
  }
  return out;
}

export function parseISODuration(iso) {
  const m = String(iso || "").match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return 0;
  return (+(m[1] || 0)) * 86400 + (+(m[2] || 0)) * 3600 + (+(m[3] || 0)) * 60 + (+(m[4] || 0));
}

export const isShort = (durationSec) => durationSec > 0 && durationSec <= SHORT_MAX_SEC;
export const ageDays = (iso, now) => (now - new Date(iso).getTime()) / DAY_MS;
export const ageMonths = (iso, now) => ageDays(iso, now) / MONTH_DAYS;

export function median(values) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Mediana y MAD de ln(vistas). */
export function baselineStats(views) {
  const clean = views.filter((v) => Number.isFinite(v) && v >= 0);
  if (!clean.length) return { n: 0, median: 0, lnMedian: 0, lnMad: 0 };
  const logs = clean.map((v) => Math.log(v + 1));
  const lnMedian = median(logs);
  const lnMad = median(logs.map((l) => Math.abs(l - lnMedian)));
  return { n: clean.length, median: median(clean), lnMedian, lnMad };
}

/**
 * Construye las listas de línea base (largos y shorts) a partir de las últimas subidas del canal.
 * videos: [{ id, views, publishedAt, durationSec }]
 * Devuelve { long: [[id, views]], short: [[id, views]] } con los más recientes primero.
 */
export function buildBaselineLists(videos, now, cfg = DEFAULT_THRESHOLDS) {
  const eligible = videos
    .filter((v) => v.publishedAt && ageDays(v.publishedAt, now) >= cfg.minAgeDays && Number.isFinite(v.views))
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
  const pick = (short) => eligible
    .filter((v) => isShort(v.durationSec) === short)
    .slice(0, cfg.baselineSize)
    .map((v) => [v.id, v.views]);
  return { long: pick(false), short: pick(true) };
}

/** Score del video contra la línea base, excluyendo al propio video. */
export function scoreAgainst(video, list, cfg = DEFAULT_THRESHOLDS) {
  const views = (list || []).filter(([id]) => id !== video.id).map(([, v]) => v);
  const st = baselineStats(views);
  if (st.n < cfg.minBaselineVideos || st.median <= 0) return { enough: false, n: st.n };
  const score = video.views / st.median;
  const z = (Math.log(video.views + 1) - st.lnMedian) / (1.4826 * Math.max(st.lnMad, MAD_FLOOR));
  return { enough: true, n: st.n, median: st.median, score, z };
}

function reject(reason) { return { decision: "reject", reason }; }

/**
 * Primera pasada sin línea base.
 * video: { id, views, publishedAt, durationSec }
 * channel: { subs, subsHidden, publishedAt, videoCount }
 * opts: { contentType: "videos" | "shorts" | "both" }
 * Devuelve { decision: "reject" | "outlier" | "needsBaseline", ... }
 */
export function precheck(video, channel, cfg = DEFAULT_THRESHOLDS, now = Date.now(), opts = {}) {
  if (!channel) return reject("canal desconocido");
  if (channel.subsHidden) return reject("suscriptores ocultos");
  const age = ageDays(video.publishedAt, now);
  if (!(age >= cfg.minAgeDays)) return reject("video demasiado reciente");
  if (age > cfg.maxAgeDays) return reject("video demasiado antiguo");
  const short = isShort(video.durationSec);
  if (opts.contentType === "videos" && short) return reject("es un short");
  if (opts.contentType === "shorts" && !short) return reject("no es un short");

  const subs = Number(channel.subs) || 0;
  const viewsPerSub = video.views / Math.max(subs, 1);

  if (subs < cfg.monetization) {
    if (video.views >= cfg.emergentMinViews) {
      return { decision: "outlier", cls: "emergente", score: viewsPerSub, z: null, basis: "subs", viewsPerSub, mega: false, short };
    }
    return reject("canal sin monetizar y vistas insuficientes");
  }

  const months = channel.publishedAt ? ageMonths(channel.publishedAt, now) : Infinity;
  const isNew = subs <= cfg.newMaxSubs && months <= cfg.newMaxAgeMonths;
  if (!isNew && viewsPerSub < cfg.consolidatedMinViewsPerSub) return reject("no supera a su propia audiencia");

  return { decision: "needsBaseline", cls: isNew ? "nuevo_monetizado" : "consolidado", viewsPerSub, short };
}

/**
 * Segunda pasada con la línea base del canal.
 * pre: resultado de precheck con decision "needsBaseline".
 * lists: { long, short } de buildBaselineLists.
 */
export function finalize(video, pre, lists, cfg = DEFAULT_THRESHOLDS) {
  const list = pre.short ? lists?.short : lists?.long;
  const s = scoreAgainst(video, list, cfg);
  if (!s.enough) {
    if (pre.viewsPerSub >= cfg.fallbackRatio) {
      return { decision: "outlier", cls: pre.cls, score: pre.viewsPerSub, z: null, basis: "subs", viewsPerSub: pre.viewsPerSub, mega: pre.viewsPerSub >= cfg.megaScore, short: pre.short, baselineN: s.n };
    }
    return reject(`línea base insuficiente (${s.n} videos)`);
  }
  if (s.score >= cfg.minScore && s.z >= cfg.minZ) {
    return { decision: "outlier", cls: pre.cls, score: s.score, z: s.z, basis: "canal", median: s.median, viewsPerSub: pre.viewsPerSub, mega: s.score >= cfg.megaScore, short: pre.short, baselineN: s.n };
  }
  return reject(`dentro de lo normal del canal (×${s.score.toFixed(1)}, z ${s.z.toFixed(1)})`);
}

// ---------------------------------------------------------------------------
// Texto: normalización, títulos → queries, similitud con títulos aprobados
// ---------------------------------------------------------------------------

export function normalizeText(s) {
  return String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function titleToQuery(title) {
  return String(title || "")
    .replace(/#[\p{L}\p{N}_]+/gu, " ")
    .replace(/\p{Extended_Pictographic}/gu, " ")
    .replace(/[|•·【】[\]()"“”]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
}

const STOPWORDS = new Set(("a al algo con como cómo de del el en es esta este esto la las lo los más mi mis no o para pero por que qué se si sin su sus te tu un una uno y ya yo " +
  "the a an and are as at be by for from how i in is it my of on or that the this to was what why with you your vs").split(" "));

export function tokens(s) {
  return new Set(normalizeText(s)
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(" ")
    .filter((w) => w.length > 2 && !STOPWORDS.has(w)));
}

export function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter / (a.size + b.size - inter);
}
