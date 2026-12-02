import { HttpError, authed, handle, json, readJson } from "../../../lib/core.js";
import { deepMerge, loadWorkspace, normalizeSettings } from "../../../lib/workspace.js";

/** Cambia nombre y/o ajustes (fusión parcial; los arrays se reemplazan enteros). */
export const onRequestPatch = handle(async (context) => {
  const ctx = await authed(context);
  const ws = await loadWorkspace(ctx, context.params.id);
  const body = await readJson(context.request);
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 80) : ws.name;
  const settings = body.settings && typeof body.settings === "object" ? normalizeSettings(deepMerge(ws.settings, body.settings)) : ws.settings;
  await ctx.db.run("UPDATE workspaces SET name = ?, settings = ? WHERE id = ?", name, JSON.stringify(settings), ws.id);
  return json({ ok: true, workspace: { ...ws, name, settings } });
});

/** Borra el cliente y todos sus datos (no toca canales/videos, que son compartidos). */
export const onRequestDelete = handle(async (context) => {
  const ctx = await authed(context);
  const ws = await loadWorkspace(ctx, context.params.id);
  const count = await ctx.db.first("SELECT COUNT(*) AS n FROM workspaces WHERE user_id = ?", ctx.user.id);
  if ((count?.n || 0) <= 1) throw new HttpError(400, "No puedes borrar tu único cliente.");
  const tables = ["outliers", "pending", "queries", "query_runs", "ideas", "approved_titles", "blocked_topics", "jobs", "daily_runs", "watched_channels"];
  await ctx.db.batch([
    ["DELETE FROM key_usage WHERE key_id IN (SELECT id FROM yt_keys WHERE workspace_id = ?)", ws.id],
    ["DELETE FROM yt_keys WHERE workspace_id = ?", ws.id],
    ...tables.map((t) => [`DELETE FROM ${t} WHERE workspace_id = ?`, ws.id]),
    ["DELETE FROM workspaces WHERE id = ?", ws.id]
  ]);
  return json({ ok: true });
});
