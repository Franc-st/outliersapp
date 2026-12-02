import Anthropic from "@anthropic-ai/sdk";
import { errorJson, getConfig, json, readUserSettings, requireUser, sheetsAction } from "./_auth.js";
import { DEFAULT_TOPICAL_PROMPT } from "./_prompts.js";

const MODEL = "claude-opus-5-5";

const OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    queries: {
      type: "array",
      items: {
        type: "object",
        properties: {
          query: { type: "string" },
          subtopic: { type: "string" }
        },
        required: ["query", "subtopic"],
        additionalProperties: false
      }
    }
  },
  required: ["queries"],
  additionalProperties: false
};

function fillTemplate(template, vars) {
  return template.replace(/\{(sector|idioma|semilla|n)\}/g, (_, k) => String(vars[k] ?? ""));
}

/**
 * body: { categoryId, categoryTitle, seed?, n?, lang?, enqueue? }
 * Ejecuta el prompt de topical map con Claude y encola las queries (source=topical_map).
 */
export async function onRequestPost(context) {
  try {
    const user = await requireUser(context);
    const { sheetsUrl } = getConfig(context);
    const body = await context.request.json();
    const settings = await readUserSettings(sheetsUrl, user.id);
    if (!settings.claudeKey) return json({ ok: false, error: "Configura tu Claude API Key en Ajustes." }, 400);

    const n = Math.min(Math.max(parseInt(body.n, 10) || 30, 5), 100);
    const prompt = fillTemplate(settings.topicalPrompt?.trim() || DEFAULT_TOPICAL_PROMPT, {
      sector: body.categoryTitle || "general",
      idioma: body.lang || "español",
      semilla: body.seed || "(ninguna)",
      n
    });

    const client = new Anthropic({ apiKey: settings.claudeKey });
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { format: { type: "json_schema", schema: OUTPUT_SCHEMA } },
      messages: [{ role: "user", content: prompt }]
    });

    if (response.stop_reason === "refusal") {
      return json({ ok: false, error: "Claude rechazó generar este topical map. Ajusta el prompt o la semilla." }, 422);
    }
    if (response.stop_reason === "max_tokens") {
      return json({ ok: false, error: "La respuesta de Claude se cortó. Pide menos queries." }, 502);
    }

    const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
    let parsed;
    try { parsed = JSON.parse(text); } catch { return json({ ok: false, error: "Claude devolvió un JSON inválido." }, 502); }
    const queries = (parsed.queries || [])
      .map((q) => ({ query: String(q.query || "").trim(), subtopic: String(q.subtopic || "").trim() }))
      .filter((q) => q.query);

    let added = 0;
    if (body.enqueue !== false && queries.length) {
      const data = await sheetsAction(sheetsUrl, {
        action: "queueAdd",
        items: queries.map((q) => ({ query: q.query, categoryId: String(body.categoryId || ""), source: "topical_map" }))
      });
      added = data.added || 0;
    }
    return json({ ok: true, queries, added });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) return json({ ok: false, error: "Claude API Key inválida." }, 400);
    if (err instanceof Anthropic.RateLimitError) return json({ ok: false, error: "Límite de Claude alcanzado; prueba en un minuto." }, 429);
    if (err instanceof Anthropic.APIError) return json({ ok: false, error: `Claude: ${err.message}` }, 502);
    return errorJson(err);
  }
}
