/**
 * Cliente de YouTube Data API v3 con pool de keys por cliente (workspace).
 * - Elige la key con más cuota restante del día (día del Pacífico).
 * - Si una key se agota o es inválida, la marca y reintenta con la siguiente.
 * - Cuenta cada fetch contra el Budget de subpeticiones.
 */
import { HttpError, decryptSecret, nowIso, quotaDay } from "./core.js";

const API_BASE = "https://www.googleapis.com/youtube/v3";
const QUOTA_REASONS = new Set(["quotaExceeded", "dailyLimitExceeded", "rateLimitExceeded", "userRateLimitExceeded"]);
const KEY_REASONS = new Set(["keyInvalid", "keyExpired", "accessNotConfigured", "ipRefererBlocked", "forbidden"]);

export class OutOfQuota extends HttpError {
  constructor() { super(429, "Sin cuota de YouTube disponible hoy en las keys de este cliente."); }
}
export class OutOfBudget extends Error {
  constructor() { super("Límite de subpeticiones de esta ejecución alcanzado."); }
}

export class YouTube {
  constructor({ db, env, budget }, workspaceId) {
    this.db = db; this.env = env; this.budget = budget; this.workspaceId = workspaceId;
    this.day = quotaDay();
    this.keys = null;
    this.spent = 0;
  }

  async init() {
    if (this.keys) return this;
    const rows = await this.db.all(
      `SELECT k.*, COALESCE(u.units, 0) AS used FROM yt_keys k
       LEFT JOIN key_usage u ON u.key_id = k.id AND u.day = ?
       WHERE k.workspace_id = ? AND k.enabled = 1`, this.day, this.workspaceId);
    this.keys = [];
    for (const r of rows) {
      try {
        this.keys.push({
          id: r.id, label: r.label, key: await decryptSecret(this.env, r.key_enc), quota: r.daily_quota,
          used: r.used, exhausted: r.exhausted_day === this.day, delta: 0, error: null, changed: false
        });
      } catch { /* key ilegible (ENC_KEY cambiado) → se ignora */ }
    }
    if (!this.keys.length) throw new HttpError(400, "Este cliente no tiene API keys de YouTube activas. Añádelas en Configuración.");
    return this;
  }

  /** Unidades disponibles hoy sumando todas las keys activas. */
  remaining() {
    return (this.keys || []).filter((k) => !k.exhausted && !k.error)
      .reduce((s, k) => s + Math.max(0, k.quota - k.used - k.delta), 0);
  }
  totalQuota() { return (this.keys || []).reduce((s, k) => s + k.quota, 0); }

  async call(endpoint, params, cost = 1) {
    await this.init();
    const candidates = this.keys
      .filter((k) => !k.exhausted && !k.error && k.quota - k.used - k.delta >= cost)
      .sort((a, b) => (b.quota - b.used - b.delta) - (a.quota - a.used - a.delta));
    if (!candidates.length) throw new OutOfQuota();

    for (const k of candidates) {
      if (!this.budget.has(1)) throw new OutOfBudget();
      const url = new URL(`${API_BASE}/${endpoint}`);
      for (const [p, v] of Object.entries({ ...params, key: k.key })) {
        if (v !== null && v !== undefined && v !== "") url.searchParams.set(p, v);
      }
      this.budget.take();
      const res = await fetch(url.toString());
      let data = {};
      try { data = await res.json(); } catch { /* cuerpo vacío */ }
      if (res.ok) {
        k.delta += cost; k.changed = true; this.spent += cost;
        return data;
      }
      const reason = data?.error?.errors?.[0]?.reason || "";
      const message = data?.error?.message || `HTTP ${res.status}`;
      if (QUOTA_REASONS.has(reason)) { k.exhausted = true; k.changed = true; continue; }
      if (KEY_REASONS.has(reason) || /API key not valid|API key expired/i.test(message)) {
        k.error = message; k.changed = true; continue;
      }
      // Error de la petición (no de la key): sí consume cuota
      k.delta += cost; k.changed = true; this.spent += cost;
      throw new HttpError(502, `YouTube ${endpoint}: ${reason || message}`);
    }
    throw new OutOfQuota();
  }

  /** Persiste uso y estado de las keys (una sola subpetición). Llamar siempre al final. */
  async flush() {
    if (!this.keys) return;
    const stmts = [];
    for (const k of this.keys.filter((x) => x.changed)) {
      if (k.delta) {
        stmts.push(["INSERT INTO key_usage (key_id, day, units) VALUES (?, ?, ?) ON CONFLICT(key_id, day) DO UPDATE SET units = units + excluded.units", k.id, this.day, k.delta]);
      }
      if (k.exhausted) stmts.push(["UPDATE yt_keys SET exhausted_day = ? WHERE id = ?", this.day, k.id]);
      if (k.error) stmts.push(["UPDATE yt_keys SET last_error = ? WHERE id = ?", `${nowIso()} ${k.error}`.slice(0, 300), k.id]);
      k.used += k.delta; k.delta = 0; k.changed = false;
    }
    if (stmts.length && this.budget.has(1)) await this.db.batch(stmts);
  }
}

/** Valida una key nueva con una llamada de 1 unidad. */
export async function testKey(key) {
  const url = `${API_BASE}/videoCategories?part=snippet&regionCode=US&key=${encodeURIComponent(key)}`;
  const res = await fetch(url);
  if (res.ok) return { ok: true };
  let data = {};
  try { data = await res.json(); } catch { /* nada */ }
  return { ok: false, error: data?.error?.message || `HTTP ${res.status}` };
}
