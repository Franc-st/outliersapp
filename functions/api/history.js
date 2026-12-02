/** Historial del buscador manual (sincronizado entre dispositivos). */
import { authed, handle, json, readJson } from "../../lib/core.js";

function parse(raw) {
  try {
    const p = JSON.parse(raw || "{}");
    return { updatedAt: p.updatedAt || "", groups: Array.isArray(p.groups) ? p.groups : [] };
  } catch {
    return { updatedAt: "", groups: [] };
  }
}

export const onRequestGet = handle(async (context) => {
  const ctx = await authed(context);
  const row = await ctx.db.first("SELECT data FROM search_history WHERE user_id = ?", ctx.user.id);
  return json({ ok: true, ...parse(row?.data) });
});

export const onRequestPost = handle(async (context) => {
  const ctx = await authed(context);
  const body = await readJson(context.request);
  const updatedAt = body.updatedAt || new Date().toISOString();
  const row = await ctx.db.first("SELECT updated_at FROM search_history WHERE user_id = ?", ctx.user.id);
  if (row?.updated_at && new Date(updatedAt) < new Date(row.updated_at)) return json({ ok: true, skipped: true, updatedAt: row.updated_at });
  const groups = Array.isArray(body.groups) ? body.groups.slice(0, 200) : [];
  await ctx.db.run("INSERT OR REPLACE INTO search_history (user_id, data, updated_at) VALUES (?, ?, ?)",
    ctx.user.id, JSON.stringify({ updatedAt, groups }), updatedAt);
  return json({ ok: true, updatedAt });
});

export const onRequestDelete = handle(async (context) => {
  const ctx = await authed(context);
  const updatedAt = new Date().toISOString();
  await ctx.db.run("INSERT OR REPLACE INTO search_history (user_id, data, updated_at) VALUES (?, ?, ?)",
    ctx.user.id, JSON.stringify({ updatedAt, groups: [] }), updatedAt);
  return json({ ok: true, updatedAt });
});
