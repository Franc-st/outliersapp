import { HttpError } from "./core.js";
import { withDefaults } from "./classify.js";

export const CLAUDE_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];

export const DEFAULT_SETTINGS = {
  niche: "",                         // descripción del cliente/nicho para Claude
  lang: "es",                        // relevanceLanguage
  region: "MX",                      // regionCode
  langs: ["es"],                     // idiomas de audio aceptados (sin etiqueta = aceptado)
  timezone: "America/Mexico_City",
  contentType: "videos",             // videos | shorts | both
  categories: [],                    // sectores activos (vacío = todos)
  thresholds: {},                    // ver DEFAULT_THRESHOLDS en classify.js
  daily: {
    enabled: true,
    hour: 6,
    budgetUnits: 0,                  // 0 = 90 % de la cuota de las keys activas
    split: { search: 50, radar: 40, popular: 10 }
  },
  ideas: { model: "claude-opus-5-5", perDay: 10, revisitWeeks: 6 },
  prompts: { topical: "", ideas: "" },
  blockedChannels: []                // [{ id, title }]: canales que nunca entran (ni outliers ni radar)
};

function isObj(v) { return v && typeof v === "object" && !Array.isArray(v); }

export function deepMerge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch || {})) {
    out[k] = isObj(v) && isObj(base[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

export function normalizeSettings(raw) {
  const s = deepMerge(DEFAULT_SETTINGS, raw || {});
  s.thresholds = withDefaults(s.thresholds);
  if (!["videos", "shorts", "both"].includes(s.contentType)) s.contentType = "videos";
  if (!CLAUDE_MODELS.includes(s.ideas.model)) s.ideas.model = DEFAULT_SETTINGS.ideas.model;
  s.categories = (Array.isArray(s.categories) ? s.categories : []).map(String);
  s.blockedChannels = (Array.isArray(s.blockedChannels) ? s.blockedChannels : [])
    .filter((c) => c && c.id).map((c) => ({ id: String(c.id), title: String(c.title || "") }));
  s.langs = (Array.isArray(s.langs) && s.langs.length ? s.langs : [s.lang]).map((l) => String(l).toLowerCase());
  try { new Intl.DateTimeFormat("en", { timeZone: s.timezone }); } catch { s.timezone = DEFAULT_SETTINGS.timezone; }
  return s;
}

export function parseWorkspace(row) {
  if (!row) return null;
  let raw = {};
  try { raw = JSON.parse(row.settings || "{}"); } catch { /* ajustes corruptos → defaults */ }
  return { id: row.id, userId: row.user_id, name: row.name, createdAt: row.created_at, settings: normalizeSettings(raw) };
}

/** Workspace del usuario o 404. El id viene del header X-Workspace o de ?ws=. */
export async function loadWorkspace(ctx, wsId) {
  const id = wsId || ctx.request?.headers.get("X-Workspace") || new URL(ctx.request.url).searchParams.get("ws");
  if (!id) throw new HttpError(400, "Falta el cliente (workspace).");
  const row = await ctx.db.first("SELECT * FROM workspaces WHERE id = ? AND user_id = ?", id, ctx.user.id);
  if (!row) throw new HttpError(404, "Cliente no encontrado.");
  return parseWorkspace(row);
}
