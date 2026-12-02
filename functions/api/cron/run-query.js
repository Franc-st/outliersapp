import { runSearchRound } from "../_youtube.js";
import { json } from "../_auth.js";

/** Comparación en tiempo constante para el secreto del cron. */
async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(String(a))),
    crypto.subtle.digest("SHA-256", enc.encode(String(b)))
  ]);
  const x = new Uint8Array(ha), y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/**
 * Llamado por el Apps Script (runDaily) una vez por query.
 * Sin sesión de usuario: se autentica con el header X-Cron-Secret == env.CRON_SECRET.
 */
export async function onRequestPost(context) {
  const secret = context.env?.CRON_SECRET;
  const provided = context.request.headers.get("X-Cron-Secret") || "";
  if (!secret) return json({ ok: false, error: "Falta configurar CRON_SECRET en Cloudflare." }, 500);
  if (!provided || !(await safeEqual(provided, secret))) return json({ ok: false, error: "No autorizado." }, 401);

  try {
    const body = await context.request.json();
    if (!body?.apiKey) return json({ ok: false, error: "Falta la API Key." }, 400);
    if (!body.query) return json({ ok: false, error: "Falta la consulta." }, 400);
    const f = body.filters || {};
    const result = await runSearchRound({
      apiKey: body.apiKey,
      query: body.query,
      videoCategoryId: body.videoCategoryId || "",
      contentType: f.contentType, durationRange: f.durationRange, publishedFilter: f.publishedFilter,
      minViews: f.minViews, minSubs: f.minSubs, maxSubs: f.maxSubs,
      langs: f.langs, primaryLang: f.primaryLang, primaryRegion: f.primaryRegion,
      maxPages: 1,
      skipLog: true
    }, context);
    return json({ ok: true, results: result.results, quotaCost: result.quotaCost });
  } catch (err) {
    return json({ ok: false, error: String(err.message || err) }, 500);
  }
}
