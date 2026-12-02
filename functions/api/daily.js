import { errorJson, getConfig, json, requireUser, sheetsAction } from "./_auth.js";

export async function onRequestGet(context) {
  try {
    await requireUser(context);
    const { sheetsUrl } = getConfig(context);
    const days = Math.min(Math.max(parseInt(new URL(context.request.url).searchParams.get("days"), 10) || 7, 1), 60);
    const data = await sheetsAction(sheetsUrl, { action: "dailyList", days }, "GET");
    return json({ ok: true, items: data.items || [], cronQuotaToday: data.cronQuotaToday || 0 });
  } catch (err) {
    return errorJson(err);
  }
}
