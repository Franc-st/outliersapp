/**
 * Llamadas a Claude con salida estructurada (JSON Schema).
 * La key es del usuario (cifrada en D1); el coste va a su cuenta de Anthropic.
 */
import { HttpError, decryptSecret } from "./core.js";

const API_URL = "https://api.anthropic.com/v1/messages";

// Modelos que aceptan el parámetro server-side `fallbacks: "default"`
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-sonnet-5-5"]);

export async function claudeKeyFor(ctx, userId) {
  const row = await ctx.db.first("SELECT claude_key_enc FROM users WHERE id = ?", userId);
  if (!row?.claude_key_enc) throw new HttpError(400, "Configura tu Claude API Key en Configuración.");
  return decryptSecret(ctx.env, row.claude_key_enc);
}

/**
 * Devuelve el objeto JSON parseado según `schema`. Consume 1 subpetición.
 * Usa la API HTTP directamente (sin SDK) para no necesitar un paso de build en Pages.
 */
export async function callStructured(ctx, { apiKey, model, system, prompt, schema, maxTokens = 16000 }) {
  if (ctx.budget) ctx.budget.take();
  const body = {
    model,
    max_tokens: maxTokens, // pragma: allow-secret
    system,
    output_config: { format: { type: "json_schema", schema } },
    messages: [{ role: "user", content: prompt }]
  };
  const headers = { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" };
  if (FALLBACK_MODELS.has(model)) {
    headers["anthropic-beta"] = "server-side-fallback-2026-07-01";
    body.fallbacks = "default";
  }
  let res;
  try {
    res = await fetch(API_URL, { method: "POST", headers, body: JSON.stringify(body) });
  } catch {
    throw new HttpError(502, "No se pudo conectar con Claude.");
  }
  let response = {};
  try { response = await res.json(); } catch { /* cuerpo vacío */ }
  if (!res.ok) {
    const msg = response?.error?.message || `HTTP ${res.status}`;
    if (res.status === 401) throw new HttpError(400, "Claude API Key inválida.");
    if (res.status === 429) throw new HttpError(429, "Límite de Claude alcanzado; prueba en un minuto.");
    throw new HttpError(502, `Claude: ${msg}`);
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
- emergente: canal sin monetizar con un video muy visto (el tema y el formato tiran solos, sin audiencia previa).
- nuevo_monetizado: canal de 1.000 a 20.000 subs que empezó a publicar hace 6 meses o menos y cuyos videos ya superan a su audiencia (lo que hace crecer canales hoy).
- consolidado_mediano: canal de 20.000 a 50.000 subs con más de 3 meses publicando que supera su media y sus suscriptores (llega fuera de su audiencia).
- consolidado: canal grande (más de 50.000 subs) que supera su media y sus suscriptores (llega fuera de su audiencia).
- exitos_sueltos: canal irregular (video típico flojo) que en los últimos 3 meses ha tenido varios videos que explotan; el tema o formato del éxito pesa más que el canal.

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
