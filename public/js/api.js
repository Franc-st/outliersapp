// Estado de sesión y llamadas a la API (/api/*).
const TOKEN_KEY = "outliers.token";
const WS_KEY = "outliers.ws";

function load(key) { try { return localStorage.getItem(key) || ""; } catch { return ""; } }
function save(key, v) { try { v ? localStorage.setItem(key, v) : localStorage.removeItem(key); } catch { /* sin storage */ } }

export const state = {
  token: load(TOKEN_KEY),
  wsId: load(WS_KEY),
  me: null,            // { user, workspaces, defaults }
  categories: [],      // [{ id, title }] del cliente actual
  listeners: new Set()
};

export function ws() {
  return state.me?.workspaces.find((w) => w.id === state.wsId) || null;
}

export function setToken(t) { state.token = t || ""; save(TOKEN_KEY, state.token); }

export function setWorkspace(id) {
  state.wsId = id; save(WS_KEY, id);
  state.categories = [];
  state.listeners.forEach((fn) => fn("workspace"));
}

export function onChange(fn) { state.listeners.add(fn); }
export function notify(what) { state.listeners.forEach((fn) => fn(what)); }

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function api(path, { method = "GET", body, params } = {}) {
  const url = new URL(`/api/${path}`, location.origin);
  for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, v);
  const headers = { "Content-Type": "application/json" };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (state.wsId) headers["X-Workspace"] = state.wsId;
  let res;
  try {
    res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, "Sin conexión con el servidor.");
  }
  let data = {};
  try { data = await res.json(); } catch { /* vacío */ }
  if (res.status === 401 && state.token) {
    setToken("");
    state.listeners.forEach((fn) => fn("logout"));
  }
  if (!res.ok || data.ok === false) throw new ApiError(res.status, data.error || `Error ${res.status}`);
  return data;
}

export async function refreshMe() {
  state.me = await api("auth/me");
  if (!state.me.workspaces.some((w) => w.id === state.wsId)) {
    state.wsId = state.me.workspaces[0]?.id || ""; save(WS_KEY, state.wsId);
  }
  return state.me;
}

/** Sectores del cliente actual (cacheados en memoria). */
export async function loadCategories() {
  if (state.categories.length) return state.categories;
  try {
    state.categories = (await api("categories")).categories;
  } catch {
    state.categories = [];
  }
  return state.categories;
}

export function categoryName(id) {
  if (!id) return "Sin sector";
  return state.categories.find((c) => c.id === String(id))?.title || `Categoría ${id}`;
}

/** Actualiza ajustes del cliente actual (fusión parcial) y refresca el estado local. */
export async function patchSettings(settings, name) {
  const res = await api(`workspaces/${state.wsId}`, { method: "PATCH", body: { settings, name } });
  const i = state.me.workspaces.findIndex((w) => w.id === state.wsId);
  if (i >= 0) state.me.workspaces[i] = res.workspace;
  return res.workspace;
}
