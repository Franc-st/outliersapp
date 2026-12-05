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
  minBaseline: 3000,          // resto de clases: línea base mínima del canal
  newMaxSubs: 20000,          // "nuevo monetizado": subs máximos; por encima, "consolidado mediano"
  newMaxAgeMonths: 6,         // "nuevo monetizado": meses máximos desde su primer video
  newMinMedianPerSub: 1,      // "nuevo monetizado": su media debe superar sus subs × esto
  midMaxSubs: 50000,          // "consolidado mediano": subs máximos; por encima, "consolidado grande"
  midMinAgeMonths: 3,         // "consolidado mediano": meses mínimos desde su primer video
  minScore: 3,                // vistas / mediana del canal
  minZ: 2.5,                  // z robusto sobre ln(vistas)
  megaScore: 10,
  consolidatedMinViewsPerSub: 1, // consolidados: el video debe superar sus subs × esto (lo recomiendan fuera de su audiencia)
  minBaselineVideos: 10,      // videos necesarios para confiar en la línea base
  minFloorVideos: 3,          // videos mínimos para comprobar la línea base mínima
  fallbackRatio: 3,           // respaldo vistas/subs cuando no hay línea base suficiente
  minAgeDays: 7,
  maxAgeDays: 180,
  baselineSize: 30,
  hitsMinBaseline: 1000,      // "éxitos sueltos": línea base mínima (por debajo de minBaseline)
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

export const CLASS_LABELS = {
  emergente: "Emergente",
  nuevo_monetizado: "Nuevo monetizado",
  consolidado_mediano: "Consolidado mediano",
  consolidado: "Consolidado grande",
  exitos_sueltos: "Éxitos sueltos"
};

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
  // Filtro gratis: con una línea base de al menos `minBaseline`, un outlier necesita minScore × minBaseline vistas.
  if (video.views < cfg.minScore * cfg.minBaseline) return reject("vistas insuficientes para su tamaño de canal");
  // Consolidado grande: debe superar a su audiencia; se comprueba gratis antes de pedir la línea base.
  if (subs > cfg.midMaxSubs && !beatsAudience(viewsPerSub, cfg)) return reject(NO_AUDIENCE);
  // Mediano o nuevo se decide en finalize, cuando ya se conoce la fecha del primer video.
  return { decision: "needsBaseline", cls: subs <= cfg.midMaxSubs ? "mediano" : "consolidado", viewsPerSub, short, subs };
}

const NO_AUDIENCE = "no supera a su número de suscriptores";
const beatsAudience = (viewsPerSub, cfg) => viewsPerSub > cfg.consolidatedMinViewsPerSub;

/**
 * Clase de un canal monetizado hasta midMaxSubs según sus subs y cuánto lleva publicando:
 * hasta newMaxSubs y ≤ newMaxAgeMonths → nuevo monetizado; más de newMaxSubs y > midMinAgeMonths → consolidado mediano.
 * Devuelve { cls } o { reason } si el canal no encaja en ninguna de las dos.
 */
export function midClass(channel, cfg = DEFAULT_THRESHOLDS, now = Date.now(), subs = channel?.subs) {
  const months = channelActiveMonths(channel, now);
  if (Number(subs) <= cfg.newMaxSubs) {
    return months <= cfg.newMaxAgeMonths ? { cls: "nuevo_monetizado" }
      : { reason: `canal de hasta ${cfg.newMaxSubs} subs con más de ${cfg.newMaxAgeMonths} meses publicando` };
  }
  return months > cfg.midMinAgeMonths ? { cls: "consolidado_mediano" }
    : { reason: `canal de más de ${cfg.newMaxSubs} subs con ${cfg.midMinAgeMonths} meses o menos publicando` };
}

/**
 * Segunda pasada con la línea base del canal.
 * pre: resultado de precheck con decision "needsBaseline".
 * channel: { baseline: { long, short } de buildBaselineLists, firstUploadAt?, publishedAt? }
 */
export function finalize(video, pre, channel, cfg = DEFAULT_THRESHOLDS, now = Date.now()) {
  const lists = channel?.baseline;
  const list = pre.short ? lists?.short : lists?.long;
  const s = scoreAgainst(video, list, cfg);
  const base = { viewsPerSub: pre.viewsPerSub, short: pre.short, baselineN: s.n, median: s.median };

  if (s.n < cfg.minFloorVideos) return reject(`pocos videos para medir su línea base (${s.n})`);

  if (pre.cls === "emergente") {
    if (s.median < cfg.emergentMinBaseline) return reject(`línea base baja (${Math.round(s.median)} vistas)`);
    const score = video.views / s.median;
    return { decision: "outlier", cls: "emergente", score, z: s.enough ? s.z : null, basis: "canal", mega: score >= cfg.megaScore, ...base };
  }

  const mid = pre.cls === "mediano" ? midClass(channel, cfg, now, pre.subs ?? channel?.subs) : { cls: pre.cls };
  const cls = mid.cls || null;
  const subs = Number(pre.subs ?? channel?.subs) || 0;
  const ok = (c, fields) => {
    if (!c) return reject(mid.reason || "canal sin clase");
    // Los consolidados además deben superar a su audiencia.
    if ((c === "consolidado" || c === "consolidado_mediano") && !beatsAudience(pre.viewsPerSub, cfg)) return reject(NO_AUDIENCE);
    // Nuevo monetizado: su media de vistas debe superar a sus suscriptores.
    if (c === "nuevo_monetizado" && !(s.median > subs * cfg.newMinMedianPerSub)) return reject(`su media (${Math.round(s.median)} vistas) no supera sus suscriptores`);
    return { decision: "outlier", cls: c, mega: fields.score >= cfg.megaScore, ...base, ...fields };
  };

  if (!s.enough) {
    // Canal con pocos videos: respaldo por vistas ÷ subs, sin bajar del ×mínimo sobre lo que sí tiene…
    const score = video.views / s.median;
    if (s.median >= cfg.minBaseline && pre.viewsPerSub >= cfg.fallbackRatio && score >= cfg.minScore) {
      const r = ok(cls, { score, z: null, basis: "subs" });
      if (r.decision === "outlier") return r;
    }
    // …o "éxitos sueltos": el video pega fuerte, supera a sus suscriptores y al menos iguala su media.
    if (video.views >= cfg.hitMinViews && beatsAudience(pre.viewsPerSub, cfg) && score >= 1) {
      return ok("exitos_sueltos", { score, z: null, basis: "pocos videos" });
    }
    return reject(`línea base insuficiente (${s.n} videos)`);
  }

  if (s.median < cfg.minBaseline) {
    const low = `línea base baja (${Math.round(s.median)} vistas)`;
    if (s.median < cfg.hitsMinBaseline) return reject(low);
    const hits = countHits(video, pre, channel, s.median, cfg, now);
    if (hits.isHit && hits.n >= cfg.minHits) {
      return ok("exitos_sueltos", { score: s.score, z: s.z, basis: `${hits.n} éxitos`, hits: hits.n });
    }
    return reject(`${low}, ${hits.n} éxito${hits.n === 1 ? "" : "s"}`);
  }

  if (s.score >= cfg.minScore && s.z >= cfg.minZ) return ok(cls, { score: s.score, z: s.z, basis: "canal" });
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
  const isHit = isHitViews(video.views) && ageDays(video.publishedAt, now) <= cfg.hitWindowDays;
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
