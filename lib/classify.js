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
  emergentMinViews: 100000,   // vistas mínimas del video para "emergente"
  emergentMinBaseline: 1000,  // emergente: línea base mínima del canal (vistas típicas)
  minBaselineSmall: 2000,     // pequeño: línea base mínima del canal (vistas típicas)
  minBaseline: 3000,          // mediano: línea base mínima del canal
  minBaselineLarge: 3000,     // grande: línea base mínima del canal
  newMaxSubs: 20000,          // clase "pequeño": subs máximos; por encima, "mediano"
  midMaxSubs: 50000,          // clase "mediano": subs máximos; por encima, "grande"
  newMaxAgeMonths: 6,         // etiqueta "nuevo": meses máximos desde su primer video
  minScore: 3,                // vistas / mediana del canal
  minZ: 2.5,                  // z robusto sobre ln(vistas)
  megaScore: 10,              // desde este × el video entra aunque no pase la z, y se marca como mega
  consolidatedMinViewsPerSub: 1, // canales monetizados: el video debe superar sus subs × esto (llega fuera de su audiencia)
  minBaselineVideos: 10,      // videos necesarios para confiar en la línea base
  minFloorVideos: 3,          // videos mínimos para comprobar la línea base mínima
  fallbackRatio: 3,           // respaldo vistas/subs cuando no hay línea base suficiente
  minAgeDays: 7,
  maxAgeDays: 180,
  baselineSize: 30,
  hitsMinBaseline: 1000,      // etiqueta "éxitos sueltos": línea base mínima (por debajo del piso de su clase)
  hitMultiple: 10,            // un éxito = video con al menos este × sobre su mediana…
  hitMinViews: 20000,         // …y al menos estas vistas
  minHits: 3,                 // éxitos necesarios (contando el video encontrado)
  hitWindowDays: 90,          // solo cuentan los videos de los últimos N días…
  hitScanVideos: 90,          // …entre sus últimos N videos del mismo formato
  hotPct7: 8,                 // radar "en racha": % de subs ganados en 7 días…
  hotMin7: 200,               // …y como mínimo estos subs
  hotPct30: 20,               // o % de subs ganados en 30 días…
  hotMin30: 500               // …y como mínimo estos subs
};

/** Clases: solo dependen del tamaño del canal. */
export const CLASS_LABELS = {
  emergente: "Emergente",
  pequeno: "Pequeño",
  mediano: "Mediano",
  grande: "Grande"
};

/** Etiquetas: se suman a cualquier clase. "en_racha" se calcula al leer (crecimiento de subs). */
export const TAG_LABELS = {
  nuevo: "Nuevo",
  exitos_sueltos: "Éxitos sueltos",
  en_racha: "En racha"
};

/** Clase de un canal según sus suscriptores. */
/** Línea base mínima (piso) según la clase por tamaño: escalonada 1.000 / 2.000 / 3.000 / 3.000. */
export function baselineFloor(cls, cfg = DEFAULT_THRESHOLDS) {
  if (cls === "emergente") return cfg.emergentMinBaseline;
  if (cls === "pequeno") return cfg.minBaselineSmall ?? cfg.minBaseline;
  if (cls === "grande") return cfg.minBaselineLarge ?? cfg.minBaseline;
  return cfg.minBaseline;
}

export function sizeClass(subs, cfg = DEFAULT_THRESHOLDS) {
  const n = Number(subs) || 0;
  if (n < cfg.monetization) return "emergente";
  if (n <= cfg.newMaxSubs) return "pequeno";
  if (n <= cfg.midMaxSubs) return "mediano";
  return "grande";
}

const MAX_ENTRY_YEARS = 30;

/**
 * Meses que lleva publicando el canal: desde su primer video si se conoce,
 * si no desde la creación de la cuenta.
 */
export function channelActiveMonths(channel, now = Date.now()) {
  const d = channel?.firstUploadAt || channel?.publishedAt;
  return d ? ageMonths(d, now) : MAX_ENTRY_YEARS * 12;
}

/** Canal "en racha" en el radar: crecimiento de subs fuerte en 7 o 30 días. */
export function isHot({ subs, subs7d, subs30d }, cfg = DEFAULT_THRESHOLDS) {
  const grew = (before, pct, min) => before != null && subs != null && subs - before >= min && subs - before >= (before * pct) / 100;
  return grew(subs7d, cfg.hotPct7, cfg.hotMin7) || grew(subs30d, cfg.hotPct30, cfg.hotMin30);
}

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
  const pick = (short, size, maxDays = Infinity) => eligible
    .filter((v) => isShort(v.durationSec) === short && ageDays(v.publishedAt, now) <= maxDays)
    .slice(0, size)
    .map((v) => [v.id, v.views]);
  return {
    long: pick(false, cfg.baselineSize),
    short: pick(true, cfg.baselineSize),
    // Ventana de "éxitos sueltos": últimos N videos de los últimos N días
    recent: { long: pick(false, cfg.hitScanVideos, cfg.hitWindowDays), short: pick(true, cfg.hitScanVideos, cfg.hitWindowDays) }
  };
}

/** Score del video contra la línea base, excluyendo al propio video. */
export function scoreAgainst(video, list, cfg = DEFAULT_THRESHOLDS) {
  const views = (list || []).filter(([id]) => id !== video.id).map(([, v]) => v);
  const st = baselineStats(views);
  if (st.n < cfg.minBaselineVideos || st.median <= 0) return { enough: false, n: st.n, median: st.median };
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
    if (video.views >= cfg.emergentMinViews) return { decision: "needsBaseline", cls: "emergente", viewsPerSub, short };
    return reject("canal sin monetizar y vistas insuficientes");
  }
  // Filtros gratis, antes de pedir la línea base:
  // con una línea base de al menos el piso de su clase, un outlier necesita minScore × ese piso…
  const cls = sizeClass(subs, cfg);
  if (video.views < cfg.minScore * baselineFloor(cls, cfg)) return reject("vistas insuficientes para su tamaño de canal");
  // …y todo canal monetizado debe superar a su audiencia.
  if (!beatsAudience(viewsPerSub, cfg)) return reject(NO_AUDIENCE);
  return { decision: "needsBaseline", cls, viewsPerSub, short, subs };
}

const NO_AUDIENCE = "no supera a su número de suscriptores";
const beatsAudience = (viewsPerSub, cfg) => viewsPerSub > cfg.consolidatedMinViewsPerSub;

/**
 * Segunda pasada con la línea base del canal.
 * pre: resultado de precheck con decision "needsBaseline".
 * channel: { baseline: { long, short, recent } de buildBaselineLists, firstUploadAt?, publishedAt? }
 * Devuelve la clase por tamaño y las etiquetas (nuevo, exitos_sueltos).
 */
export function finalize(video, pre, channel, cfg = DEFAULT_THRESHOLDS, now = Date.now()) {
  const lists = channel?.baseline;
  const list = pre.short ? lists?.short : lists?.long;
  const s = scoreAgainst(video, list, cfg);
  const base = { viewsPerSub: pre.viewsPerSub, short: pre.short, baselineN: s.n, median: s.median };

  if (s.n < cfg.minFloorVideos) return reject(`pocos videos para medir su línea base (${s.n})`);

  const tags = channelActiveMonths(channel, now) <= cfg.newMaxAgeMonths ? ["nuevo"] : [];

  if (pre.cls === "emergente") {
    if (s.median < cfg.emergentMinBaseline) return reject(`línea base baja (${Math.round(s.median)} vistas)`);
    const score = video.views / s.median;
    return { decision: "outlier", cls: "emergente", score, z: s.enough ? s.z : null, basis: "canal", mega: score >= cfg.megaScore, ...base, tags };
  }

  const cls = pre.cls;
  const floor = baselineFloor(cls, cfg);
  const ok = (fields, extraTags = []) => ({ decision: "outlier", cls, mega: fields.score >= cfg.megaScore, ...base, ...fields, tags: [...tags, ...extraTags] });

  if (!s.enough) {
    // Canal con pocos videos: respaldo por vistas ÷ subs, sin bajar del ×mínimo sobre lo que sí tiene…
    const score = video.views / s.median;
    if (s.median >= floor && pre.viewsPerSub >= cfg.fallbackRatio && score >= cfg.minScore) {
      return ok({ score, z: null, basis: "subs" });
    }
    // …o "éxitos sueltos": el video pega fuerte, supera a sus suscriptores y al menos iguala su media.
    if (video.views >= cfg.hitMinViews && score >= 1) {
      return ok({ score, z: null, basis: "pocos videos" }, ["exitos_sueltos"]);
    }
    return reject(`línea base insuficiente (${s.n} videos)`);
  }

  if (s.median < floor) {
    const low = `línea base baja (${Math.round(s.median)} vistas)`;
    if (s.median < cfg.hitsMinBaseline) return reject(low);
    const hits = countHits(video, pre, channel, s.median, cfg, now);
    if (hits.isHit && hits.n >= cfg.minHits) {
      return ok({ score: s.score, z: s.z, basis: `${hits.n} éxitos`, hits: hits.n }, ["exitos_sueltos"]);
    }
    return reject(`${low}, ${hits.n} éxito${hits.n === 1 ? "" : "s"}`);
  }

  // 3× su media y constancia (z); desde megaScore× entra aunque el canal sea muy irregular.
  if (s.score >= cfg.minScore && (s.z >= cfg.minZ || s.score >= cfg.megaScore)) return ok({ score: s.score, z: s.z, basis: "canal" });
  return reject(`dentro de lo normal del canal (×${s.score.toFixed(1)}, z ${s.z.toFixed(1)})`);
}

/**
 * Éxitos recientes del canal: videos de la ventana (últimos hitScanVideos en hitWindowDays) con
 * hitMultiple× su mediana y hitMinViews vistas. Cuenta el video encontrado si también lo es.
 */
export function countHits(video, pre, channel, med, cfg = DEFAULT_THRESHOLDS, now = Date.now()) {
  const recent = channel?.baseline?.recent;
  const list = (pre.short ? recent?.short : recent?.long) || [];
  const isHitViews = (v) => v >= cfg.hitMultiple * med && v >= cfg.hitMinViews;
  const others = list.filter(([id, v]) => id !== video.id && isHitViews(v)).length;
  // El video encontrado cuenta en toda su ventana de edad (hasta maxAgeDays); los demás, en hitWindowDays.
  const isHit = isHitViews(video.views) && ageDays(video.publishedAt, now) <= Math.max(cfg.hitWindowDays, cfg.maxAgeDays);
  return { isHit, n: others + (isHit ? 1 : 0) };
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
