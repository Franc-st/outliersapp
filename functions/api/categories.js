import { getCategories } from "./_youtube.js";
import { errorJson, json, requireUser } from "./_auth.js";

export async function onRequestPost(context) {
  try {
    await requireUser(context);
    const body = await context.request.json();
    if (!body?.apiKey) return json({ ok: false, error: "Falta la API Key." }, 400);
    return json({ ok: true, ...(await getCategories(body, context)) });
  } catch (err) {
    return errorJson(err);
  }
}
