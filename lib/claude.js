/**
 * Llamadas a Claude con salida estructurada (JSON Schema).
 * La key es del usuario (cifrada en D1); el coste va a su cuenta de Anthropic.
 */
import Anthropic from "@anthropic-ai/sdk";
import { HttpError, decryptSecret } from "./core.js";

// Modelos que aceptan el parámetro server-side `fallbacks: "default"`
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-sonnet-5-5"]);

export async function claudeKeyFor(ctx, userId) {
  const row = await ctx.db.first("SELECT claude_key_enc FROM users WHERE id = ?", userId);
  if (!row?.claude_key_enc) throw new HttpError(400, "Configura tu Claude API Key en Configuración.");
  return decryptSecret(ctx.env, row.claude_key_enc);
}

/** Devuelve el objeto JSON parseado según `schema`. Consume 1 subpetición. */
export async function callStructured(ctx, { apiKey, model, system, prompt, schema, maxTokens = 16000 }) {
  if (ctx.budget) ctx.budget.take();
  const client = new Anthropic({ apiKey, maxRetries: 0 });
  const params = {
    model,
    max_tokens: maxTokens, // pragma: allow-secret
    system,
    output_config: { format: { type: "json_schema", schema } },
    messages: [{ role: "user", content: prompt }]
  };
  let response;
  try {
    response = FALLBACK_MODELS.has(model)
      ? await client.beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
      : await client.messages.create(params);
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new HttpError(400, "Claude API Key inválida.");
    if (err instanceof Anthropic.RateLimitError) throw new HttpError(429, "Límite de Claude alcanzado; prueba en un minuto.");
    if (err instanceof Anthropic.APIError) throw new HttpError(502, `Claude: ${err.message}`);
    throw err;
  }
  if (response.stop_reason === "refusal") throw new HttpError(422, "Claude rechazó esta petición. Ajusta el prompt.");
  if (response.stop_reason === "max_tokens") throw new HttpError(502, "La respuesta de Claude se cortó. Pide menos elementos.");
  const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(502, "Claude devolvió un JSON inválido.");
  }
}

export function fillTemplate(template, vars) {
  return String(template).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k] ?? "") : m));
}

export const DEFAULT_TOPICAL_PROMPT = `Construye un topical map del sector "{sector}" para un canal de YouTube en {idioma}.
Cliente / nicho: {nicho}
Semilla (opcional): {semilla}

Títulos que ya funcionaron para este cliente (úsalos como referencia de tono y temas):
{ejemplos}

Temas que el cliente NO quiere tratar (evítalos): {bloqueados}

Devuelve {n} queries de búsqueda que la gente escribe en YouTube dentro de este sector, cubriendo subtemas distintos (pilares, problemas, comparativas, tutoriales, tendencias). Cada query: corta (2-7 palabras), en {idioma}, como una búsqueda real, no como un título.`;

export const DEFAULT_IDEAS_PROMPT = `Eres el estratega de contenido de un canal de YouTube.
Cliente / nicho: {nicho}
Idioma del canal: {idioma}

Abajo tienes los outliers detectados hoy: videos que rinden muy por encima de lo normal de su canal. Clases:
- emergente: canal sin monetizar con muchas vistas (el tema y el formato tiran solos).
- nuevo_monetizado: canal de menos de 12 meses que acaba de monetizar.
- consolidado: canal establecido que supera su media y su propia audiencia.

Agrupa los outliers por tema/ángulo y propone hasta {n} ideas de video para el cliente. Cada idea:
- title: título propuesto para el cliente (no copies el original).
- angle: el ángulo o enfoque concreto.
- pattern: el patrón que se repite (formato del título, gancho, promesa).
- why_it_works: por qué funciona, citando las señales (clase, ×score, vistas).
- category_id: id del sector del video fuente principal.
- source_video_ids: ids de los outliers que respaldan la idea.
- adaptations: 2-3 variantes concretas para el cliente.

Prioriza ideas respaldadas por varios outliers o por clases distintas. No repitas ideas recientes ni toques temas bloqueados.

Títulos aprobados por el cliente (lo que le gusta):
{aprobados}

Temas bloqueados (no proponer): {bloqueados}

Ideas de los últimos 30 días (no repetir): {recientes}

Outliers de hoy (JSON):
{outliers}`;
