/** Estado de la corrida diaria del cliente: plan, cola de trabajos, cuota y errores recientes. */
import { addDays, dayIn, handle, json, quotaDay } from "../../lib/core.js";
import { wsContext } from "../../lib/http.js";

export const onRequestGet = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const today = dayIn(ws.settings.timezone);
  const [runs, jobs, failed, keys, counts] = await ctx.db.batch([
    ["SELECT * FROM daily_runs WHERE workspace_id = ? AND day >= ? ORDER BY day DESC", ws.id, addDays(today, -6)],
    [`SELECT type, status, COUNT(*) AS n FROM jobs WHERE workspace_id = ? AND (status IN ('queued', 'running') OR created_at >= ?)
      GROUP BY type, status`, ws.id, addDays(today, -1)],
    ["SELECT id, type, payload, last_error, updated_at FROM jobs WHERE workspace_id = ? AND status = 'failed' ORDER BY id DESC LIMIT 10", ws.id],
    [`SELECT k.label, k.last4, k.daily_quota, k.enabled, k.exhausted_day, COALESCE(u.units, 0) AS used
      FROM yt_keys k LEFT JOIN key_usage u ON u.key_id = k.id AND u.day = ? WHERE k.workspace_id = ?`, quotaDay(), ws.id],
    [`SELECT
        (SELECT COUNT(*) FROM outliers WHERE workspace_id = ?1 AND day = ?2 AND discarded = 0) AS outliers_today,
        (SELECT COUNT(*) FROM pending WHERE workspace_id = ?1) AS pending,
        (SELECT COUNT(*) FROM ideas WHERE workspace_id = ?1 AND status = 'new') AS ideas_new,
        (SELECT COUNT(*) FROM queries WHERE workspace_id = ?1 AND status = 'active') AS queries_active,
        (SELECT COUNT(*) FROM watched_channels WHERE workspace_id = ?1 AND active = 1) AS radar_channels,
        (SELECT COUNT(*) FROM approved_titles WHERE workspace_id = ?1) AS approved_titles`, ws.id, today]
  ]);
  const r = (x) => x.results || [];
  return json({
    ok: true, today, quotaDay: quotaDay(),
    daily: ws.settings.daily,
    runs: r(runs).map((d) => ({ ...d, planned: safe(d.planned) })),
    jobs: r(jobs),
    failed: r(failed),
    keys: r(keys).map((k) => ({ label: k.label, masked: `••••${k.last4}`, quota: k.daily_quota, used: k.used, enabled: !!k.enabled, exhausted: k.exhausted_day === quotaDay() })),
    counts: r(counts)[0] || {}
  });
});

function safe(raw) {
  try { return JSON.parse(raw || "null"); } catch { return null; }
}
