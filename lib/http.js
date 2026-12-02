/**
 * Ayudas para los endpoints de Pages Functions.
 */
import { HttpError, authed } from "./core.js";
import { loadWorkspace } from "./workspace.js";
import { YouTube } from "./youtube.js";
import { jaccard, tokens } from "./classify.js";

/** Usuario + workspace (cliente) + cliente de YouTube perezoso. */
export async function wsContext(context, opts = {}) {
  const ctx = await authed(context, opts);
  const ws = await loadWorkspace(ctx);
  ctx.yt = new YouTube(ctx, ws.id);
  return { ctx, ws };
}

export function query(context) {
  return new URL(context.request.url).searchParams;
}

export function intParam(value, def, min, max) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(Math.max(n, min), max);
}

export function requireFields(body, ...names) {
  for (const n of names) {
    if (body[n] === undefined || body[n] === null || String(body[n]).trim() === "") throw new HttpError(400, `Falta ${n}.`);
  }
}

export const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

export const placeholders = (n) => Array.from({ length: n }, () => "?").join(",");

/** Extrae un ID de video de una URL de YouTube o lo devuelve tal cual. */
export function videoIdFrom(s) {
  const str = String(s || "").trim();
  const m = str.match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([\w-]{11})/);
  if (m) return m[1];
  return /^[\w-]{11}$/.test(str) ? str : null;
}

/**
 * Similitud con títulos aprobados (badge "≈ aprobado").
 * Carga hasta 2.000 títulos en una subpetición y compara por Jaccard de palabras.
 */
export async function approvedMatcher(ctx, wsId, threshold = 0.45) {
  const rows = await ctx.db.all("SELECT title FROM approved_titles WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 2000", wsId);
  const list = rows.map((r) => ({ title: r.title, tk: tokens(r.title) })).filter((r) => r.tk.size >= 2);
  return (title) => {
    if (!list.length) return null;
    const tk = tokens(title);
    let best = null;
    for (const a of list) {
      const s = jaccard(tk, a.tk);
      if (s >= threshold && (!best || s > best.sim)) best = { title: a.title, sim: Math.round(s * 100) / 100 };
    }
    return best;
  };
}
