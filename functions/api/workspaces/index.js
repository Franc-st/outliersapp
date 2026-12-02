import { HttpError, authed, handle, json, nowIso, randomId, readJson } from "../../../lib/core.js";
import { deepMerge, normalizeSettings, parseWorkspace } from "../../../lib/workspace.js";

export const onRequestGet = handle(async (context) => {
  const ctx = await authed(context);
  const rows = await ctx.db.all("SELECT * FROM workspaces WHERE user_id = ? ORDER BY created_at", ctx.user.id);
  return json({ ok: true, workspaces: rows.map(parseWorkspace) });
});

/** Crea un cliente. body: { name, settings?, copyFrom? } */
export const onRequestPost = handle(async (context) => {
  const ctx = await authed(context);
  const body = await readJson(context.request);
  const name = String(body.name || "").trim().slice(0, 80);
  if (!name) throw new HttpError(400, "Pon un nombre al cliente.");
  let base = {};
  if (body.copyFrom) {
    const src = await ctx.db.first("SELECT * FROM workspaces WHERE id = ? AND user_id = ?", body.copyFrom, ctx.user.id);
    if (src) base = parseWorkspace(src).settings;
  }
  const settings = normalizeSettings(deepMerge(base, body.settings || {}));
  const id = randomId("ws_");
  await ctx.db.run("INSERT INTO workspaces (id, user_id, name, settings, created_at) VALUES (?, ?, ?, ?, ?)",
    id, ctx.user.id, name, JSON.stringify(settings), nowIso());
  return json({ ok: true, workspace: { id, userId: ctx.user.id, name, settings } });
});
