/**
 * Worker cron de Outliersapp: cada 2 min planifica el día de cada cliente
 * y procesa la cola de trabajos (búsquedas, radar, populares, líneas base, ideas).
 * No expone nada por HTTP: solo responde al Cron Trigger.
 */
import { tick } from "../../lib/jobs.js";

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      tick(env).then(
        (log) => {
          if (log.planned.length || log.jobs.length || log.errors.length) console.log(JSON.stringify(log));
        },
        (err) => console.error("tick falló:", err?.stack || err)
      )
    );
  },
  async fetch() {
    return new Response("Not found", { status: 404 });
  }
};
