import { getConfig, historyKeyForUser, json, requireUser, sheetsGet, sheetsSet } from "./_auth.js";

function parseHistory(raw) {
  if (!raw) return { updatedAt: "", groups: [] };
  try {
    const parsed = JSON.parse(raw);
    return {
      updatedAt: parsed.updatedAt || "",
      groups: Array.isArray(parsed.groups) ? parsed.groups : []
    };
  } catch {
    return { updatedAt: "", groups: [] };
  }
}

function isStaleUpdate(incomingUpdatedAt, currentUpdatedAt) {
  if (!incomingUpdatedAt || !currentUpdatedAt) return false;
  return new Date(incomingUpdatedAt).getTime() < new Date(currentUpdatedAt).getTime();
}

export async function onRequestGet(context) {
  try {
    const user = await requireUser(context);
    const { sheetsUrl } = getConfig(context);
    const raw = await sheetsGet(sheetsUrl, historyKeyForUser(user.id));
    const parsed = parseHistory(raw);
    return json({ ok: true, updatedAt: parsed.updatedAt, groups: parsed.groups });
  } catch (err) {
    return json({ ok: false, error: String(err.message || err) }, 401);
  }
}

export async function onRequestPost(context) {
  try {
    const user = await requireUser(context);
    const { sheetsUrl } = getConfig(context);
    const body = await context.request.json();
    const key = historyKeyForUser(user.id);
    const current = parseHistory(await sheetsGet(sheetsUrl, key));
    const updatedAt = body.updatedAt || new Date().toISOString();
    if (isStaleUpdate(updatedAt, current.updatedAt)) {
      return json({ ok: true, skipped: true, updatedAt: current.updatedAt });
    }
    const groups = Array.isArray(body.groups) ? body.groups : [];
    await sheetsSet(sheetsUrl, key, JSON.stringify({ updatedAt, groups }));
    return json({ ok: true, updatedAt });
  } catch (err) {
    return json({ ok: false, error: String(err.message || err) }, 401);
  }
}

export async function onRequestDelete(context) {
  try {
    const user = await requireUser(context);
    const { sheetsUrl } = getConfig(context);
    let updatedAt = new Date().toISOString();
    try {
      const body = await context.request.json();
      updatedAt = body.updatedAt || updatedAt;
    } catch {}
    await sheetsSet(sheetsUrl, historyKeyForUser(user.id), JSON.stringify({ updatedAt, groups: [] }));
    return json({ ok: true, updatedAt });
  } catch (err) {
    return json({ ok: false, error: String(err.message || err) }, 401);
  }
}
