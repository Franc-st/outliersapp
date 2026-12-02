/**
 * Migración única desde la versión con Google Sheets / Apps Script.
 * body: { sheetsUrl, email, password }
 * Verifica tu contraseña contra el hash guardado en Sheets y copia: usuario (mismo id y hash),
 * API key de YouTube → pool del primer cliente, Claude key, prompt de topical map e historial.
 */
import {
  Budget, Db, HttpError, encryptSecret, handle, hashPassword, json, normalizeEmail, nowIso, quotaDay,
  randomId, readJson, requireSecret, safeEqual, signToken
} from "../../../lib/core.js";
import { normalizeSettings } from "../../../lib/workspace.js";
import { testKey } from "../../../lib/youtube.js";

const enc = new TextEncoder();

async function sha256Hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sheetsGet(base, key) {
  const res = await fetch(`${base}?action=get&key=${encodeURIComponent(key)}`, { redirect: "follow" });
  let data = null;
  try { data = await res.json(); } catch { throw new HttpError(502, "El Apps Script no respondió JSON. ¿La URL /exec es correcta?"); }
  if (!data?.ok || !data.value) return null;
  return typeof data.value === "string" ? data.value : JSON.stringify(data.value);
}

const parse = (raw) => { try { return JSON.parse(raw || "null"); } catch { return null; } };

export const onRequestPost = handle(async ({ env, request }) => {
  const db = new Db(env.DB, new Budget());
  const body = await readJson(request);
  const url = String(body.sheetsUrl || "").trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) {
    throw new HttpError(400, "La URL debe ser la del Apps Script: https://script.google.com/macros/s/…/exec");
  }
  const email = normalizeEmail(body.email);
  if (await db.first("SELECT id FROM users WHERE email = ?", email)) {
    throw new HttpError(409, "Esa cuenta ya existe en la versión nueva. Inicia sesión normalmente.");
  }

  const old = parse(await sheetsGet(url, `user:${await sha256Hex(email)}`));
  if (!old?.id || !old.salt || !old.passwordHash) throw new HttpError(401, "Email o contraseña incorrectos.");
  const hash = await hashPassword(String(body.password || ""), old.salt);
  if (!(await safeEqual(hash, old.passwordHash))) throw new HttpError(401, "Email o contraseña incorrectos.");

  const [settingsRaw, historyRaw] = await Promise.all([sheetsGet(url, `settings:${old.id}`), sheetsGet(url, `history:${old.id}`)]);
  const oldSettings = parse(settingsRaw) || {};
  const history = parse(historyRaw);

  const now = nowIso();
  const wsId = randomId("ws_");
  const settings = normalizeSettings({ prompts: { topical: oldSettings.topicalPrompt || "", ideas: "" } });
  const stmts = [
    ["INSERT INTO users (id, email, name, salt, password_hash, claude_key_enc, claude_key_last4, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      old.id, email, old.name || "", old.salt, old.passwordHash,
      oldSettings.claudeKey ? await encryptSecret(env, oldSettings.claudeKey) : null,
      oldSettings.claudeKey ? String(oldSettings.claudeKey).slice(-4) : null, old.createdAt || now],
    ["INSERT INTO workspaces (id, user_id, name, settings, created_at) VALUES (?, ?, ?, ?, ?)", wsId, old.id, "Mi canal", JSON.stringify(settings), now]
  ];
  const report = { user: true, youtubeKey: false, claudeKey: !!oldSettings.claudeKey, topicalPrompt: !!oldSettings.topicalPrompt, historyGroups: 0 };

  const ytKey = String(oldSettings.apiKey || "").trim();
  if (ytKey) {
    const t = await testKey(ytKey);
    report.youtubeKey = t.ok ? true : `no válida: ${t.error}`;
    const keyId = randomId("yk_");
    stmts.push(["INSERT INTO yt_keys (id, workspace_id, label, key_enc, last4, daily_quota, enabled, last_error, created_at) VALUES (?, ?, ?, ?, ?, 10000, ?, ?, ?)",
      keyId, wsId, "Key importada", await encryptSecret(env, ytKey), ytKey.slice(-4), t.ok ? 1 : 0, t.ok ? null : t.error, now]);
    stmts.push(["INSERT INTO key_usage (key_id, day, units) VALUES (?, ?, 1)", keyId, quotaDay()]);
  }
  if (history && Array.isArray(history.groups)) {
    report.historyGroups = history.groups.length;
    stmts.push(["INSERT OR REPLACE INTO search_history (user_id, data, updated_at) VALUES (?, ?, ?)",
      old.id, JSON.stringify({ updatedAt: history.updatedAt || now, groups: history.groups.slice(0, 200) }), history.updatedAt || now]);
  }
  await db.batch(stmts);

  const user = { id: old.id, email, name: old.name || "" };
  return json({ ok: true, token: await signToken(user, requireSecret(env, "AUTH_SECRET")), user, report });
});
