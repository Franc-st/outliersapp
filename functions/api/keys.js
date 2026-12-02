/**
 * Pool de API keys de YouTube por cliente. Las keys se guardan cifradas y
 * el navegador solo ve los últimos 4 caracteres.
 */
import { HttpError, encryptSecret, handle, json, nowIso, quotaDay, randomId, readJson } from "../../lib/core.js";
import { testKey } from "../../lib/youtube.js";
import { query, wsContext } from "../../lib/http.js";

export const onRequestGet = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const day = quotaDay();
  const rows = await ctx.db.all(
    `SELECT k.id, k.label, k.last4, k.daily_quota, k.enabled, k.exhausted_day, k.last_error, k.created_at, COALESCE(u.units, 0) AS used
     FROM yt_keys k LEFT JOIN key_usage u ON u.key_id = k.id AND u.day = ?
     WHERE k.workspace_id = ? ORDER BY k.created_at`, day, ws.id);
  const keys = rows.map((r) => ({
    id: r.id, label: r.label, masked: `••••${r.last4}`, dailyQuota: r.daily_quota, enabled: !!r.enabled,
    used: r.used, exhaustedToday: r.exhausted_day === day, lastError: r.last_error || "", createdAt: r.created_at
  }));
  const active = keys.filter((k) => k.enabled);
  return json({
    ok: true, day, keys,
    totals: { quota: active.reduce((s, k) => s + k.dailyQuota, 0), used: active.reduce((s, k) => s + k.used, 0) }
  });
});

/** body: { key, label?, dailyQuota? } — valida la key con 1 unidad antes de guardarla. */
export const onRequestPost = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const body = await readJson(context.request);
  const key = String(body.key || "").trim();
  if (!/^[\w-]{30,60}$/.test(key)) throw new HttpError(400, "Eso no parece una API key de YouTube.");
  const existing = await ctx.db.all("SELECT label FROM yt_keys WHERE workspace_id = ? AND last4 = ?", ws.id, key.slice(-4));
  if (existing.length) throw new HttpError(409, `Ya hay una key terminada en ${key.slice(-4)} (${existing[0].label}).`);
  ctx.budget.take();
  const test = await testKey(key);
  if (!test.ok) throw new HttpError(400, `YouTube rechazó la key: ${test.error}`);
  const id = randomId("yk_");
  const label = String(body.label || "").trim().slice(0, 60) || `Key ${key.slice(-4)}`;
  const quota = Math.min(Math.max(parseInt(body.dailyQuota, 10) || 10000, 100), 1000000);
  await ctx.db.batch([
    ["INSERT INTO yt_keys (id, workspace_id, label, key_enc, last4, daily_quota, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)",
      id, ws.id, label, await encryptSecret(ctx.env, key), key.slice(-4), quota, nowIso()],
    ["INSERT INTO key_usage (key_id, day, units) VALUES (?, ?, 1)", id, quotaDay()]
  ]);
  return json({ ok: true, id });
});

/** body: { id, label?, enabled?, dailyQuota? } */
export const onRequestPatch = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const body = await readJson(context.request);
  const row = await ctx.db.first("SELECT * FROM yt_keys WHERE id = ? AND workspace_id = ?", body.id, ws.id);
  if (!row) throw new HttpError(404, "Key no encontrada.");
  const label = typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 60) : row.label;
  const enabled = typeof body.enabled === "boolean" ? (body.enabled ? 1 : 0) : row.enabled;
  const quota = body.dailyQuota ? Math.min(Math.max(parseInt(body.dailyQuota, 10) || row.daily_quota, 100), 1000000) : row.daily_quota;
  // Reactivar limpia el error y el "agotada hoy"
  const reset = enabled && !row.enabled;
  await ctx.db.run(
    `UPDATE yt_keys SET label = ?, enabled = ?, daily_quota = ?, last_error = CASE WHEN ? THEN NULL ELSE last_error END,
       exhausted_day = CASE WHEN ? THEN NULL ELSE exhausted_day END WHERE id = ?`,
    label, enabled, quota, reset ? 1 : 0, reset ? 1 : 0, row.id);
  return json({ ok: true });
});

export const onRequestDelete = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const id = query(context).get("id");
  await ctx.db.batch([
    ["DELETE FROM key_usage WHERE key_id = (SELECT id FROM yt_keys WHERE id = ? AND workspace_id = ?)", id, ws.id],
    ["DELETE FROM yt_keys WHERE id = ? AND workspace_id = ?", id, ws.id]
  ]);
  return json({ ok: true });
});
