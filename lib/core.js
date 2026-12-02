/**
 * Infraestructura compartida por Pages Functions y el Worker cron:
 * respuestas JSON, contador de subpeticiones, D1, sesiones, contraseñas y cifrado de API keys.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();
const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30;
const PBKDF2_ITERATIONS = 100000; // igual que v1, para que los hashes importados sigan sirviendo

// ---------------------------------------------------------------------------
// Respuestas
// ---------------------------------------------------------------------------

export function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
  });
}

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function errorJson(err) {
  const status = err instanceof HttpError ? err.status : 500;
  if (status >= 500) console.error(err);
  return json({ ok: false, error: String(err?.message || err) }, status);
}

/** Envuelve un handler: captura errores y responde JSON. */
export const handle = (fn) => async (context) => {
  try { return await fn(context); } catch (err) { return errorJson(err); }
};

export async function readJson(request) {
  try { return await request.json(); } catch { return {}; }
}

// ---------------------------------------------------------------------------
// Presupuesto de subpeticiones (plan gratis: 50 por ejecución, D1 incluido; un batch = 1)
// ---------------------------------------------------------------------------

export class Budget {
  constructor(max = 45) { this.max = max; this.used = 0; }
  take(n = 1) { this.used += n; }
  left() { return this.max - this.used; }
  has(n = 1) { return this.left() >= n; }
}

/** Envoltorio de D1 que cuenta cada llamada contra el Budget. */
export class Db {
  constructor(d1, budget) {
    if (!d1) throw new HttpError(500, "Falta el binding DB (D1). Revisa wrangler.toml.");
    this.d1 = d1; this.budget = budget;
  }
  prep(sql, params = []) { return this.d1.prepare(sql).bind(...params); }
  async all(sql, ...params) { this.budget.take(); return (await this.prep(sql, params).all()).results || []; }
  async first(sql, ...params) { this.budget.take(); return (await this.prep(sql, params).first()) || null; }
  async run(sql, ...params) { this.budget.take(); return this.prep(sql, params).run(); }
  /** stmts: [[sql, ...params]] — una sola subpetición. */
  async batch(stmts) {
    const list = stmts.filter(Boolean);
    if (!list.length) return [];
    this.budget.take();
    return this.d1.batch(list.map(([sql, ...params]) => this.prep(sql, params)));
  }
}

// ---------------------------------------------------------------------------
// Fechas
// ---------------------------------------------------------------------------

export const nowIso = () => new Date().toISOString();

/** Fecha YYYY-MM-DD en una zona horaria. */
export function dayIn(timeZone, date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}
export function hourIn(timeZone, date = new Date()) {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" }).format(date));
}
/** Día de cuota de YouTube (se reinicia a medianoche del Pacífico). */
export const quotaDay = (date = new Date()) => dayIn("America/Los_Angeles", date);

export function addDays(dayStr, n) {
  const d = new Date(`${dayStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Ids y base64url
// ---------------------------------------------------------------------------

export function b64url(bytes) {
  let bin = "";
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
export function fromB64url(s) {
  const padded = s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}
export function randomId(prefix = "", bytes = 12) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return prefix + b64url(arr);
}

// ---------------------------------------------------------------------------
// Contraseñas y sesiones (JWT HS256)
// ---------------------------------------------------------------------------

export const normalizeEmail = (e) => String(e || "").trim().toLowerCase();

export async function hashPassword(password, salt) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: PBKDF2_ITERATIONS }, base, 256);
  return b64url(new Uint8Array(bits));
}

async function hmacKey(secret) {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signToken(user, secret) {
  const header = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = b64url(enc.encode(JSON.stringify({
    sub: user.id, email: user.email, name: user.name || "", exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS
  })));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

export async function verifyToken(token, secret) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new HttpError(401, "Sesión inválida.");
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), fromB64url(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw new HttpError(401, "Sesión inválida.");
  const data = JSON.parse(dec.decode(fromB64url(parts[1])));
  if (!data.exp || data.exp < Math.floor(Date.now() / 1000)) throw new HttpError(401, "Sesión expirada.");
  return data;
}

export function requireSecret(env, name) {
  const v = env?.[name];
  if (!v) throw new HttpError(500, `Falta configurar ${name} en Cloudflare.`);
  return v;
}

/** Contexto estándar de un endpoint autenticado. */
export async function authed(context, { budget = 45 } = {}) {
  const { env, request } = context;
  const header = request.headers.get("Authorization") || "";
  const session = await verifyToken(header.startsWith("Bearer ") ? header.slice(7) : "", requireSecret(env, "AUTH_SECRET"));
  const b = new Budget(budget);
  const db = new Db(env.DB, b);
  return { env, request, db, budget: b, user: { id: session.sub, email: session.email, name: session.name || "" } };
}

// ---------------------------------------------------------------------------
// Cifrado de API keys en reposo (AES-GCM con ENC_KEY)
// ---------------------------------------------------------------------------

async function aesKey(env) {
  const raw = await crypto.subtle.digest("SHA-256", enc.encode(requireSecret(env, "ENC_KEY")));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptSecret(env, plain) {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(env), enc.encode(plain));
  return `${b64url(iv)}.${b64url(new Uint8Array(ct))}`;
}

export async function decryptSecret(env, stored) {
  const [iv, ct] = String(stored || "").split(".");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64url(iv) }, await aesKey(env), fromB64url(ct));
  return dec.decode(pt);
}

/** Comparación en tiempo constante. */
export async function safeEqual(a, b) {
  const [ha, hb] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(String(a))), crypto.subtle.digest("SHA-256", enc.encode(String(b)))]);
  const x = new Uint8Array(ha), y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
