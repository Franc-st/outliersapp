import { errorJson, getConfig, json, requireUser, sheetsAction } from "./_auth.js";

export async function onRequestGet(context) {
  try {
    await requireUser(context);
    const { sheetsUrl } = getConfig(context);
    const data = await sheetsAction(sheetsUrl, { action: "queueList" }, "GET");
    return json({ ok: true, items: data.items || [] });
  } catch (err) {
    return errorJson(err);
  }
}

/** body.op: add | update | remove | importTitles */
export async function onRequestPost(context) {
  try {
    await requireUser(context);
    const { sheetsUrl } = getConfig(context);
    const body = await context.request.json();
    let data;
    switch (body.op) {
      case "add": {
        const items = (Array.isArray(body.items) ? body.items : []).map((it) => ({
          query: String(it.query || ""), categoryId: String(it.categoryId || ""), source: "manual", priority: Number(it.priority) || 0
        }));
        data = await sheetsAction(sheetsUrl, { action: "queueAdd", items });
        break;
      }
      case "update":
        data = await sheetsAction(sheetsUrl, { action: "queueUpdate", id: body.id, status: body.status, priority: body.priority, categoryId: body.categoryId });
        break;
      case "remove":
        data = await sheetsAction(sheetsUrl, { action: "queueUpdate", id: body.id, remove: true });
        break;
      case "importTitles": {
        const titles = (Array.isArray(body.titles) ? body.titles : []).map(String).filter(Boolean).slice(0, 2000);
        data = await sheetsAction(sheetsUrl, { action: "importTitles", titles, categoryId: String(body.categoryId || "") });
        break;
      }
      default:
        return json({ ok: false, error: "Operación desconocida." }, 400);
    }
    return json({ ok: true, added: data.added ?? 0 });
  } catch (err) {
    return errorJson(err);
  }
}
