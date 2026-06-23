import { getConfig, historyKeyForUser, json, requireUser, sheetsGet, sheetsSet } from "./_auth.js";

export async function onRequestGet(context) {
  try {
    const user = await requireUser(context);
    const { sheetsUrl } = getConfig(context.env);
    const raw = await sheetsGet(sheetsUrl, historyKeyForUser(user.id));
    if (!raw) return json({ ok: true, groups: [] });
    const parsed = JSON.parse(raw);
    return json({ ok: true, groups: Array.isArray(parsed.groups) ? parsed.groups : [] });
  } catch (err) {
    return json({ ok: false, error: String(err.message || err) }, 401);
  }
}

export async function onRequestPost(context) {
  try {
    const user = await requireUser(context);
    const { sheetsUrl } = getConfig(context.env);
    const body = await context.request.json();
    const groups = Array.isArray(body.groups) ? body.groups : [];
    await sheetsSet(sheetsUrl, historyKeyForUser(user.id), JSON.stringify({ updatedAt: new Date().toISOString(), groups }));
    return json({ ok: true });
  } catch (err) {
    return json({ ok: false, error: String(err.message || err) }, 401);
  }
}

export async function onRequestDelete(context) {
  try {
    const user = await requireUser(context);
    const { sheetsUrl } = getConfig(context.env);
    await sheetsSet(sheetsUrl, historyKeyForUser(user.id), JSON.stringify({ updatedAt: new Date().toISOString(), groups: [] }));
    return json({ ok: true });
  } catch (err) {
    return json({ ok: false, error: String(err.message || err) }, 401);
  }
}
