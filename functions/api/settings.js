import { getConfig, json, readUserSettings, requireUser, settingsKeyForUser, sheetsSet } from "./_auth.js";
import { DEFAULT_TOPICAL_PROMPT } from "./_prompts.js";

const DAILY_DEFAULTS = {
  budget: 9000,
  categories: [],
  filters: {
    contentType: "videos", durationRange: "any", publishedFilter: "30",
    minViews: 0, minSubs: 1000, maxSubs: 0,
    langs: ["en"], primaryLang: "en", primaryRegion: "US"
  }
};

function maskKey(key) {
  return key ? `••••${key.slice(-4)}` : "";
}

/** Lo que ve el navegador: la key de Claude nunca vuelve en claro. */
function publicSettings(s) {
  const daily = s.daily || {};
  return {
    apiKey: typeof s.apiKey === "string" ? s.apiKey : "", // pragma: allow-secret
    claudeKeyMasked: maskKey(s.claudeKey || ""),
    topicalPrompt: typeof s.topicalPrompt === "string" ? s.topicalPrompt : "",
    defaultTopicalPrompt: DEFAULT_TOPICAL_PROMPT,
    daily: {
      budget: Number(daily.budget) || DAILY_DEFAULTS.budget,
      categories: Array.isArray(daily.categories) ? daily.categories.map(String) : [],
      filters: { ...DAILY_DEFAULTS.filters, ...(daily.filters || {}) }
    },
    updatedAt: s.updatedAt || ""
  };
}

export async function onRequestGet(context) {
  try {
    const user = await requireUser(context);
    const { sheetsUrl } = getConfig(context);
    const settings = await readUserSettings(sheetsUrl, user.id);
    return json({ ok: true, settings: publicSettings(settings), userId: user.id });
  } catch (err) {
    return json({ ok: false, error: String(err.message || err) }, 401);
  }
}

/** Fusiona: solo cambia los campos presentes en el body. */
export async function onRequestPost(context) {
  try {
    const user = await requireUser(context);
    const { sheetsUrl } = getConfig(context);
    const body = await context.request.json();
    const current = await readUserSettings(sheetsUrl, user.id);
    const next = { ...current };

    if (typeof body.apiKey === "string") next.apiKey = body.apiKey.trim();
    if (typeof body.claudeKey === "string" && body.claudeKey.trim()) next.claudeKey = body.claudeKey.trim();
    if (typeof body.topicalPrompt === "string") next.topicalPrompt = body.topicalPrompt;
    if (body.daily && typeof body.daily === "object") {
      const d = body.daily;
      next.daily = {
        budget: Math.min(Math.max(parseInt(d.budget, 10) || DAILY_DEFAULTS.budget, 200), 10000),
        categories: Array.isArray(d.categories) ? d.categories.map(String) : [],
        filters: { ...DAILY_DEFAULTS.filters, ...(d.filters || {}) }
      };
    }
    next.updatedAt = new Date().toISOString();

    await sheetsSet(sheetsUrl, settingsKeyForUser(user.id), JSON.stringify(next));
    return json({ ok: true, settings: publicSettings(next) });
  } catch (err) {
    return json({ ok: false, error: String(err.message || err) }, 401);
  }
}
