import { runRelated } from "./_youtube.js";
import { json, requireUser } from "./_auth.js";

export async function onRequestPost(context) {
  try {
    await requireUser(context);
    const body = await context.request.json();
    if (!body || !body.apiKey) return json({ ok: false, error: "Falta la API Key." }, 400);
    if (!body.videoId || !body.title) return json({ ok: false, error: "Faltan datos del vídeo." }, 400);
    const result = await runRelated(body, context);
    return json({ ok: true, ...result });
  } catch (err) {
    const msg = String(err.message || err);
    return json({ ok: false, error: msg }, msg.includes("Sesion") ? 401 : 500);
  }
}
