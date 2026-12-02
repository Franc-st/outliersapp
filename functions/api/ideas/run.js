/** Genera ahora las ideas con los outliers pendientes (no espera al cron). */
import { handle, json } from "../../../lib/core.js";
import { generateIdeas } from "../../../lib/ideas.js";
import { wsContext } from "../../../lib/http.js";

export const onRequestPost = handle(async (context) => {
  const { ctx, ws } = await wsContext(context);
  const res = await generateIdeas(ctx, ws);
  return json({ ok: true, ...res, message: res.outliers ? `${res.created} ideas nuevas a partir de ${res.outliers} outliers.` : "No hay outliers nuevos de los últimos 2 días." });
});
