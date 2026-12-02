/**
 * Ejecución manual de la corrida diaria (para probar sin esperar al cron).
 * body: { action: "plan" | "process" | "cancel" }
 *  - plan: planifica hoy aunque no sea la hora (si no se planificó ya).
 *  - process: procesa un lote de la cola (lo mismo que hace el cron cada 2 min).
 *  - cancel: cancela los trabajos en cola de este cliente.
 */
import { HttpError, dayIn, handle, json, nowIso, readJson } from "../../lib/core.js";
import { tick } from "../../lib/jobs.js";
import { wsContext } from "../../lib/http.js";

export const onRequestPost = handle(async (context) => {
  const { ctx, ws } = await wsContext(context, { budget: 5 });
  const body = await readJson(context.request);
  switch (body.action) {
    case "plan":
      // Un intento fallido de hoy (p. ej. aún no había keys) no bloquea replanificar
      await ctx.db.run("DELETE FROM daily_runs WHERE workspace_id = ? AND day = ? AND budget = 0", ws.id, dayIn(ws.settings.timezone));
      return json({ ok: true, log: await tick(ctx.env, { workspaceId: ws.id, forcePlan: true, planOnly: true, maxSubrequests: 40 }) });
    case "process":
      return json({ ok: true, log: await tick(ctx.env, { workspaceId: ws.id, maxSubrequests: 40, maxMs: 25000 }) });
    case "cancel": {
      const res = await ctx.db.run("UPDATE jobs SET status = 'failed', last_error = 'cancelado', updated_at = ? WHERE workspace_id = ? AND status = 'queued'", nowIso(), ws.id);
      return json({ ok: true, cancelled: res.meta?.changes || 0 });
    }
    default:
      throw new HttpError(400, "Acción no válida.");
  }
});
