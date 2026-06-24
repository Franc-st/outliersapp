import { getConfig, json, requireUser, settingsKeyForUser, sheetsGet, sheetsSet } from "./_auth.js";

function safeSettings(raw) {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return {
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
      updatedAt: parsed.updatedAt || ""
    };
  } catch {
    return {};
  }
}

export async function onRequestGet(context) {
  try {
    const user = await requireUser(context);
    const { sheetsUrl } = getConfig(context);
    const raw = await sheetsGet(sheetsUrl, settingsKeyForUser(user.id));
    return json({ ok: true, settings: safeSettings(raw) });
  } catch (err) {
    return json({ ok: false, error: String(err.message || err) }, 401);
  }
}

export async function onRequestPost(context) {
  try {
    const user = await requireUser(context);
    const { sheetsUrl } = getConfig(context);
    const body = await context.request.json();
    const settings = {
      apiKey: String(body.apiKey || "").trim(),
      updatedAt: new Date().toISOString()
    };
    await sheetsSet(sheetsUrl, settingsKeyForUser(user.id), JSON.stringify(settings));
    return json({ ok: true, settings });
  } catch (err) {
    return json({ ok: false, error: String(err.message || err) }, 401);
  }
}
