const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30;
const PBKDF2_ITERATIONS = 100000;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
  });
}

export function getConfig(context = {}) {
  const env = context?.env || context || {};
  const request = context?.request;
  const headerSheetsUrl = String(request?.headers?.get("X-History-Sheets-Url") || "").trim();
  const sheetsUrl = headerSheetsUrl || env?.HISTORY_SHEETS_URL || "";
  const authSecret = env?.AUTH_SECRET;
  if (!sheetsUrl) throw new Error("Falta configurar la URL de Sheets.");
  if (!authSecret) throw new Error("Falta configurar AUTH_SECRET en Cloudflare.");
  return { sheetsUrl, authSecret };
}

export function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

export function publicUser(user) {
  return { id: user.id, email: user.email, name: user.name || "" };
}

export async function sha256Hex(value) {
  const buf = await crypto.subtle.digest("SHA-256", textEncoder.encode(value));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function b64urlFromBytes(bytes) {
  let bin = "";
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function b64urlEncode(value) {
  return b64urlFromBytes(textEncoder.encode(value));
}

export function b64urlToBytes(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

export function b64urlDecode(value) {
  return textDecoder.decode(b64urlToBytes(value));
}

export function randomB64url(bytes = 16) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return b64urlFromBytes(arr);
}

async function importHmacKey(secret) {
  return crypto.subtle.importKey("raw", textEncoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signToken(user, secret) {
  const header = b64urlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64urlEncode(JSON.stringify({
    sub: user.id,
    email: user.email,
    name: user.name || "",
    exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS
  }));
  const input = `${header}.${payload}`;
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, textEncoder.encode(input));
  return `${input}.${b64urlFromBytes(new Uint8Array(sig))}`;
}

export async function verifyToken(token, secret) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new Error("Sesion invalida.");
  const [header, payload, signature] = parts;
  const input = `${header}.${payload}`;
  const key = await importHmacKey(secret);
  const ok = await crypto.subtle.verify("HMAC", key, b64urlToBytes(signature), textEncoder.encode(input));
  if (!ok) throw new Error("Sesion invalida.");
  const data = JSON.parse(b64urlDecode(payload));
  if (!data.exp || data.exp < Math.floor(Date.now() / 1000)) throw new Error("Sesion expirada.");
  return data;
}

export async function hashPassword(password, salt) {
  const baseKey = await crypto.subtle.importKey("raw", textEncoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: textEncoder.encode(salt), iterations: PBKDF2_ITERATIONS },
    baseKey,
    256
  );
  return b64urlFromBytes(new Uint8Array(bits));
}

export async function sheetsGet(sheetsUrl, key) {
  const url = `${sheetsUrl}${sheetsUrl.includes("?") ? "&" : "?"}action=get&key=${encodeURIComponent(key)}`;
  const res = await fetch(url);
  const data = await res.json();
  if (data?.ok && data.value) return data.value;
  return null;
}

export async function sheetsSet(sheetsUrl, key, value) {
  await fetch(sheetsUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "set", key, value, exp: 0 })
  });
}

export async function userKeyForEmail(email) {
  return `user:${await sha256Hex(normalizeEmail(email))}`;
}

export function historyKeyForUser(userId) {
  return `history:${userId}`;
}

export function settingsKeyForUser(userId) {
  return `settings:${userId}`;
}

export async function getUserByEmail(sheetsUrl, email) {
  const raw = await sheetsGet(sheetsUrl, await userKeyForEmail(email));
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function saveUser(sheetsUrl, user) {
  await sheetsSet(sheetsUrl, await userKeyForEmail(user.email), JSON.stringify(user));
}

export async function requireUser(context) {
  const { authSecret } = getConfig(context);
  const header = context.request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const session = await verifyToken(token, authSecret);
  return { id: session.sub, email: session.email, name: session.name || "" };
}

/** Llama a una acción del Apps Script y devuelve su JSON (lanza si ok=false). */
export async function sheetsAction(sheetsUrl, payload, method = "POST") {
  let res;
  if (method === "GET") {
    const params = new URLSearchParams(Object.entries(payload).map(([k, v]) => [k, String(v)]));
    res = await fetch(`${sheetsUrl}${sheetsUrl.includes("?") ? "&" : "?"}${params}`);
  } else {
    res = await fetch(sheetsUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
  }
  let data;
  try { data = await res.json(); } catch { throw new Error("Respuesta inválida del Apps Script. ¿Actualizaste code.gs y volviste a desplegar?"); }
  if (!data?.ok) throw new Error(data?.error || "Error del Apps Script.");
  return data;
}

export async function readUserSettings(sheetsUrl, userId) {
  const raw = await sheetsGet(sheetsUrl, settingsKeyForUser(userId));
  if (!raw) return {};
  try { return JSON.parse(raw) || {}; } catch { return {}; }
}

/** Respuesta de error uniforme: 401 para sesión, 500 para el resto. */
export function errorJson(err) {
  const msg = String(err?.message || err);
  return json({ ok: false, error: msg }, /Sesion/i.test(msg) ? 401 : 500);
}
