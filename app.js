/**
 * Outliers App v8
 * Static UI + Cloudflare Functions backend.
 * Accounts and history are stored remotely through the private Sheets backend.
 */

"use strict";

const API = {
  search: "/api/search",
  related: "/api/related",
  login: "/api/auth/login",
  register: "/api/auth/register",
  me: "/api/auth/me",
  settings: "/api/settings",
  history: "/api/history"
};

const DISPLAY_STEP = 20;
const ROUND_SCAN_HINT = 100;
const DAILY_QUOTA = 10000;
const SESSION_KEY = "outliers_session";
const USER_KEY = "outliers_user";
const HISTORY_SHEETS_KEY = "history_sheets_url";
const HISTORY_RESULTS_CAP = 80;

const numberFmt = new Intl.NumberFormat("es-ES");
const PUB_LABELS = { any: "Cualquiera", "1h": "Ultima hora", "7": "1 sem", "30": "1 mes", "90": "3 meses", "180": "6 meses", "365": "1 ano", "1095": "3 anos", "1825": "5 anos", older: "+5 anos" };

const state = {
  apiKey: localStorage.getItem("yt_api_key") || "",
  historySheetsUrl: localStorage.getItem(HISTORY_SHEETS_KEY) || "",
  sessionToken: localStorage.getItem(SESSION_KEY) || "",
  user: readStoredUser(),
  historyLoaded: false,
  query: "",
  contentType: "videos",
  durationRange: "any",
  publishedFilter: "any",
  minViews: 0,
  minSubs: 0,
  maxSubs: 0,
  sortBy: "ratio",
  langs: ["en"],
  primaryLang: "en",
  primaryRegion: "US",
  nextPageToken: null,
  exhausted: false,
  loading: false,
  shownVideoIds: new Set(),
  pool: [],
  displayCount: 0,
  quotaUsed: 0
};

let historyGroups = [];
let historyUpdatedAt = "";
let historySaveQueue = Promise.resolve();
let historyBootstrapPromise = Promise.resolve();

const els = {
  quota: document.getElementById("quota"),
  tabBtns: document.querySelectorAll(".tab-btn"),
  tabPanels: document.querySelectorAll(".tab-panel"),
  apiKey: document.getElementById("apiKey"),
  saveKeyBtn: document.getElementById("saveKeyBtn"),
  keyStatus: document.getElementById("keyStatus"),
  apiKeyRow: document.getElementById("apiKeyRow"),
  apiKeySaved: document.getElementById("apiKeySaved"),
  apiKeyMasked: document.getElementById("apiKeyMasked"),
  editKeyBtn: document.getElementById("editKeyBtn"),
  historyUrlRow: document.getElementById("historyUrlRow"),
  historyUrl: document.getElementById("historyUrl"),
  saveHistoryUrlBtn: document.getElementById("saveHistoryUrlBtn"),
  historyUrlStatus: document.getElementById("historyUrlStatus"),
  historyUrlSaved: document.getElementById("historyUrlSaved"),
  historyUrlMasked: document.getElementById("historyUrlMasked"),
  editHistoryUrlBtn: document.getElementById("editHistoryUrlBtn"),
  authStatus: document.getElementById("authStatus"),
  loginEmail: document.getElementById("loginEmail"),
  loginPassword: document.getElementById("loginPassword"),
  loginBtn: document.getElementById("loginBtn"),
  registerName: document.getElementById("registerName"),
  registerEmail: document.getElementById("registerEmail"),
  registerPassword: document.getElementById("registerPassword"),
  registerBtn: document.getElementById("registerBtn"),
  logoutBtn: document.getElementById("logoutBtn"),
  authForms: document.getElementById("authForms"),
  authSignedIn: document.getElementById("authSignedIn"),
  authUserName: document.getElementById("authUserName"),
  form: document.getElementById("searchForm"),
  query: document.getElementById("query"),
  contentType: document.getElementById("contentType"),
  publishedFilter: document.getElementById("publishedFilter"),
  durationRange: document.getElementById("durationRange"),
  minSubs: document.getElementById("minSubs"),
  maxSubs: document.getElementById("maxSubs"),
  minViews: document.getElementById("minViews"),
  searchBtn: document.getElementById("searchBtn"),
  resultsHeader: document.getElementById("resultsHeader"),
  resultsCount: document.getElementById("resultsCount"),
  sortBy: document.getElementById("sortBy"),
  status: document.getElementById("status"),
  results: document.getElementById("results"),
  showMoreBtn: document.getElementById("showMoreBtn"),
  historyList: document.getElementById("historyList"),
  clearHistoryBtn: document.getElementById("clearHistoryBtn")
};

function readStoredUser() {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) || "null");
  } catch {
    return null;
  }
}

function activateTab(id) {
  els.tabBtns.forEach((b) => b.classList.toggle("active", b.dataset.tab === id));
  els.tabPanels.forEach((p) => p.classList.toggle("hidden", p.id !== id));
}

els.tabBtns.forEach((btn) => btn.addEventListener("click", () => activateTab(btn.dataset.tab)));

function todayStr() {
  return new Date().toISOString().slice(0, 10);
}

function loadQuota() {
  try {
    const s = JSON.parse(localStorage.getItem("yt_quota") || "{}");
    state.quotaUsed = s.date === todayStr() ? (s.used || 0) : 0;
  } catch {
    state.quotaUsed = 0;
  }
  saveQuota();
  renderQuota();
}

function saveQuota() {
  localStorage.setItem("yt_quota", JSON.stringify({ date: todayStr(), used: state.quotaUsed }));
}

function addQuota(u) {
  state.quotaUsed += u || 0;
  saveQuota();
  renderQuota();
}

function renderQuota() {
  els.quota.textContent = `Cuota estimada hoy: ${numberFmt.format(state.quotaUsed)} / ${numberFmt.format(DAILY_QUOTA)}`;
  els.quota.classList.toggle("warn", state.quotaUsed >= DAILY_QUOTA * 0.8);
}

async function callApi(path, payload = {}, options = {}) {
  const headers = { "Content-Type": "application/json" };
  if (state.sessionToken && options.auth !== false) headers.Authorization = `Bearer ${state.sessionToken}`;
  if (state.historySheetsUrl) headers["X-History-Sheets-Url"] = state.historySheetsUrl;
  const res = await fetch(path, {
    method: options.method || "POST",
    headers,
    body: options.method === "GET" ? undefined : JSON.stringify(payload)
  });
  let data;
  try {
    data = await res.json();
  } catch {
    data = { ok: false, error: "Respuesta invalida del servidor." };
  }
  if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function buildSearchPayload(pageToken) {
  return {
    apiKey: state.apiKey,
    query: state.query,
    contentType: state.contentType,
    durationRange: state.durationRange,
    publishedFilter: state.publishedFilter,
    minViews: state.minViews,
    minSubs: state.minSubs,
    maxSubs: state.maxSubs,
    langs: state.langs,
    primaryLang: state.primaryLang,
    primaryRegion: state.primaryRegion,
    pageToken: pageToken || null
  };
}

function formatDuration(s) {
  s = s || 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return (h > 0 ? `${h}:` : "") + `${mm}:${String(sec).padStart(2, "0")}`;
}

function formatRatio(r) {
  if (!isFinite(r)) return "∞×";
  if (r >= 100) return `${Math.round(r)}×`;
  return `${r.toFixed(1)}×`;
}

function formatDate(iso) {
  try {
    return new Date(iso).toLocaleDateString("es-ES", { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return "";
  }
}

function formatDateTime(iso) {
  try {
    return new Date(iso).toLocaleString("es-ES", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

function pubLabel(v) {
  return PUB_LABELS[v] || v;
}

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML;
}

function setStatus(msg, isError = false) {
  els.status.innerHTML = msg;
  els.status.className = "status" + (isError ? " error" : "");
}

function setHint(el, msg, type) {
  el.textContent = msg;
  el.className = "hint" + (type ? ` ${type}` : "");
}

function compactUrl(url) {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname.length > 24 ? `${parsed.pathname.slice(0, 24)}…` : parsed.pathname}`;
  } catch {
    return maskSecret(url, 8);
  }
}

function maskSecret(str, visible = 4) {
  if (!str) return "";
  if (str.length <= visible) return "•".repeat(str.length);
  return "•".repeat(Math.min(str.length - visible, 16)) + str.slice(-visible);
}

function getLangSelection() {
  const checked = [...document.querySelectorAll(".lang-check:checked")];
  if (!checked.length) return { langs: ["en"], primaryLang: "en", primaryRegion: "US" };
  return {
    langs: [...new Set(checked.map((c) => c.dataset.lang))],
    primaryLang: checked[0].dataset.lang,
    primaryRegion: checked[0].dataset.region || ""
  };
}

function renderKeyState() {
  if (state.apiKey) {
    els.apiKeyRow.classList.add("hidden");
    els.apiKeySaved.classList.remove("hidden");
    els.apiKeyMasked.textContent = maskSecret(state.apiKey);
  } else {
    els.apiKeyRow.classList.remove("hidden");
    els.apiKeySaved.classList.add("hidden");
  }
}

function renderHistoryUrlState() {
  if (state.historySheetsUrl) {
    els.historyUrlRow.classList.add("hidden");
    els.historyUrlSaved.classList.remove("hidden");
    els.historyUrlMasked.textContent = compactUrl(state.historySheetsUrl);
  } else {
    els.historyUrlRow.classList.remove("hidden");
    els.historyUrlSaved.classList.add("hidden");
  }
}

function renderAuthState() {
  const signedIn = !!state.user;
  els.authForms.classList.toggle("hidden", signedIn);
  els.authSignedIn.classList.toggle("hidden", !signedIn);
  els.authUserName.textContent = signedIn ? `${state.user.name || state.user.email} (${state.user.email})` : "";
  if (!state.historySheetsUrl) {
    els.authStatus.textContent = "Configura la URL de Sheets para poder crear cuentas y guardar historial.";
  } else {
    els.authStatus.textContent = signedIn ? "Sesion activa. El historial se guarda en tu cuenta." : "Inicia sesion para guardar y recuperar tu historial.";
  }
  els.clearHistoryBtn.disabled = !signedIn;
  renderHistory();
}

function saveSession(token, user) {
  state.sessionToken = token;
  state.user = user;
  localStorage.setItem(SESSION_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
  renderAuthState();
}

function clearSession() {
  state.sessionToken = "";
  state.user = null;
  historyGroups = [];
  historyUpdatedAt = "";
  state.historyLoaded = false;
  localStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(USER_KEY);
  renderAuthState();
}

async function syncSettingsFromAccount() {
  if (!state.user || !state.historySheetsUrl) return;
  const data = await callApi(API.settings, {}, { method: "GET" });
  const settings = data.settings || {};
  if (settings.apiKey) {
    state.apiKey = settings.apiKey;
    localStorage.setItem("yt_api_key", state.apiKey);
    renderKeyState();
  }
}

async function saveAccountSettings() {
  if (!state.user || !state.historySheetsUrl) return;
  await callApi(API.settings, {
    apiKey: state.apiKey || ""
  });
}

async function bootstrapAccount() {
  if (!state.sessionToken) {
    renderAuthState();
    return;
  }
  if (!state.historySheetsUrl) {
    renderAuthState();
    return;
  }
  try {
    const data = await callApi(API.me, {}, { method: "GET" });
    state.user = data.user;
    localStorage.setItem(USER_KEY, JSON.stringify(data.user));
    renderAuthState();
    await syncSettingsFromAccount();
    await loadRemoteHistory();
  } catch {
    clearSession();
  }
}

async function authLogin() {
  try {
    if (!state.historySheetsUrl) return setHint(els.authStatus, "Pega primero la URL de Sheets en Ajustes.", "err");
    const email = els.loginEmail.value.trim();
    const password = els.loginPassword.value;
    const data = await callApi(API.login, { email, password }, { auth: false });
    saveSession(data.token, data.user);
    els.loginPassword.value = "";
    await syncSettingsFromAccount();
    await saveAccountSettings();
    await loadRemoteHistory();
  } catch (err) {
    setHint(els.authStatus, err.message, "err");
  }
}

async function authRegister() {
  try {
    if (!state.historySheetsUrl) return setHint(els.authStatus, "Pega primero la URL de Sheets en Ajustes.", "err");
    const name = els.registerName.value.trim();
    const email = els.registerEmail.value.trim();
    const password = els.registerPassword.value;
    const data = await callApi(API.register, { name, email, password }, { auth: false });
    saveSession(data.token, data.user);
    els.registerPassword.value = "";
    await saveAccountSettings();
    await loadRemoteHistory();
  } catch (err) {
    setHint(els.authStatus, err.message, "err");
  }
}

els.saveKeyBtn.addEventListener("click", async () => {
  const key = els.apiKey.value.trim();
  if (!key) return setHint(els.keyStatus, "La clave no puede estar vacia.", "err");
  state.apiKey = key;
  localStorage.setItem("yt_api_key", key);
  els.apiKey.value = "";
  renderKeyState();
  try {
    await saveAccountSettings();
    setHint(els.keyStatus, "Guardado correctamente.", "ok");
  } catch (err) {
    setHint(els.keyStatus, `Guardado en este navegador, pero no en la cuenta: ${err.message}`, "err");
  }
});

els.saveHistoryUrlBtn.addEventListener("click", async () => {
  const url = els.historyUrl.value.trim();
  if (!url) return setHint(els.historyUrlStatus, "La URL no puede estar vacia.", "err");
  state.historySheetsUrl = url;
  localStorage.setItem(HISTORY_SHEETS_KEY, url);
  els.historyUrl.value = "";
  setHint(els.historyUrlStatus, "URL guardada correctamente.", "ok");
  renderHistoryUrlState();
  renderAuthState();
  try {
    await bootstrapAccount();
    await saveAccountSettings();
  } catch (err) {
    setHint(els.historyUrlStatus, `URL guardada en este navegador. Inicia sesion para sincronizar: ${err.message}`, "err");
  }
});

els.editKeyBtn.addEventListener("click", () => {
  els.apiKeyRow.classList.remove("hidden");
  els.apiKeySaved.classList.add("hidden");
  els.apiKey.value = state.apiKey;
  els.apiKey.focus();
  setHint(els.keyStatus, "", "");
});

els.editHistoryUrlBtn.addEventListener("click", () => {
  els.historyUrlRow.classList.remove("hidden");
  els.historyUrlSaved.classList.add("hidden");
  els.historyUrl.value = state.historySheetsUrl;
  els.historyUrl.focus();
  setHint(els.historyUrlStatus, "", "");
});

els.loginBtn.addEventListener("click", authLogin);
els.registerBtn.addEventListener("click", authRegister);
els.logoutBtn.addEventListener("click", clearSession);

els.contentType.addEventListener("change", syncDurationState);
els.sortBy.addEventListener("change", () => {
  state.sortBy = els.sortBy.value;
  renderAll();
});

function syncDurationState() {
  els.durationRange.disabled = els.contentType.value === "shorts";
}

function normalizeQuery(query) {
  return (query || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function makeSearchSignature(filters) {
  return JSON.stringify({
    query: normalizeQuery(filters.query),
    contentType: filters.contentType || "videos",
    publishedFilter: filters.publishedFilter || "any",
    durationRange: filters.durationRange || "any",
    minViews: Number(filters.minViews) || 0,
    minSubs: Number(filters.minSubs) || 0,
    maxSubs: Number(filters.maxSubs) || 0,
    langCodes: (filters.langCodes || []).map((l) => ({ lang: l.lang, region: l.region || "" }))
  });
}

function makeVersionId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function snapshotFilters() {
  return {
    query: state.query,
    contentType: state.contentType,
    publishedFilter: state.publishedFilter,
    durationRange: state.durationRange,
    minViews: state.minViews,
    minSubs: state.minSubs,
    maxSubs: state.maxSubs,
    sortBy: state.sortBy,
    langCodes: [...document.querySelectorAll(".lang-check:checked")].map((c) => ({ lang: c.dataset.lang, region: c.dataset.region || "" }))
  };
}

function buildCurrentSearchSnapshot() {
  const filters = snapshotFilters();
  return {
    query: filters.query,
    normalizedQuery: normalizeQuery(filters.query),
    signature: makeSearchSignature(filters),
    filters
  };
}

function serializeVideo(v) {
  return {
    id: v.id,
    title: v.title,
    channelTitle: v.channelTitle,
    publishedAt: v.publishedAt,
    thumbnail: v.thumbnail,
    views: v.views,
    subs: v.subs,
    diff: v.diff,
    ratio: v.ratio,
    durationSec: v.durationSec
  };
}

async function loadRemoteHistory() {
  if (!state.user) {
    historyGroups = [];
    historyUpdatedAt = "";
    renderHistory();
    return;
  }
  if (!state.historySheetsUrl) {
    historyGroups = [];
    historyUpdatedAt = "";
    state.historyLoaded = false;
    renderHistory();
    return;
  }
  const data = await callApi(API.history, {}, { method: "GET" });
  historyGroups = Array.isArray(data.groups) ? data.groups : [];
  historyUpdatedAt = data.updatedAt || "";
  state.historyLoaded = true;
  renderHistory();
}

async function saveRemoteHistory(updatedAt = new Date().toISOString()) {
  if (!state.user) return;
  if (!state.historySheetsUrl) return;
  historyUpdatedAt = updatedAt;
  const payload = {
    updatedAt,
    groups: JSON.parse(JSON.stringify(historyGroups))
  };
  historySaveQueue = historySaveQueue
    .catch(() => {})
    .then(() => callApi(API.history, payload));
  await historySaveQueue;
}

function findHistoryGroup(normalizedQuery) {
  return historyGroups.find((g) => g.normalizedQuery === normalizedQuery);
}

function findHistoryVersionBySignature(signature) {
  for (const group of historyGroups) {
    const version = (group.versions || []).find((v) => v.signature === signature);
    if (version) return { group, version };
  }
  return null;
}

function findHistoryVersionById(versionId) {
  for (const group of historyGroups) {
    const version = (group.versions || []).find((v) => String(v.id) === String(versionId));
    if (version) return { group, version };
  }
  return null;
}

function persistHistorySnapshot(snapshot, payload = {}, options = {}) {
  const now = new Date().toISOString();
  const normalizedQuery = snapshot.normalizedQuery || normalizeQuery(snapshot.query);
  let group = findHistoryGroup(normalizedQuery);

  if (!group) {
    group = { id: normalizedQuery || `query-${makeVersionId()}`, query: snapshot.query || "", normalizedQuery, createdAt: now, updatedAt: now, versions: [] };
    historyGroups.unshift(group);
  }

  let version = (group.versions || []).find((v) => v.signature === snapshot.signature);
  if (version) {
    if (options.bumpRun) {
      version.lastRunAt = now;
      version.runCount = (version.runCount || 1) + 1;
    }
    version.filters = { ...snapshot.filters };
  } else {
    version = {
      id: makeVersionId(),
      signature: snapshot.signature,
      createdAt: now,
      lastRunAt: now,
      runCount: 1,
      filters: { ...snapshot.filters },
      results: [],
      count: 0,
      nextPageToken: null,
      exhausted: true,
      shownIds: []
    };
    group.versions.unshift(version);
  }

  if (Object.prototype.hasOwnProperty.call(payload, "results")) version.results = payload.results || [];
  if (Object.prototype.hasOwnProperty.call(payload, "count")) version.count = Number(payload.count) || 0;
  if (Object.prototype.hasOwnProperty.call(payload, "nextPageToken")) version.nextPageToken = payload.nextPageToken || null;
  if (Object.prototype.hasOwnProperty.call(payload, "exhausted")) version.exhausted = !!payload.exhausted;
  if (Object.prototype.hasOwnProperty.call(payload, "shownIds")) version.shownIds = Array.isArray(payload.shownIds) ? payload.shownIds : [];

  group.query = snapshot.query || group.query;
  group.updatedAt = now;
  group.versions.sort((a, b) => new Date(b.lastRunAt) - new Date(a.lastRunAt));
  historyGroups.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  renderHistory();
  const savePromise = saveRemoteHistory(now);
  return { group, version, savePromise };
}

async function updateCurrentHistorySnapshot() {
  const snapshot = buildCurrentSearchSnapshot();
  const persisted = persistHistorySnapshot(snapshot, {
    results: state.pool.slice(0, HISTORY_RESULTS_CAP).map(serializeVideo),
    count: state.pool.length,
    nextPageToken: state.nextPageToken,
    exhausted: state.exhausted,
    shownIds: [...state.shownVideoIds].slice(0, 200)
  });
  await persisted.savePromise;
}

function loadVersionIntoSearch(version) {
  const f = version.filters || {};
  els.query.value = f.query || "";
  els.contentType.value = f.contentType || "videos";
  els.publishedFilter.value = f.publishedFilter || "any";
  els.durationRange.value = f.durationRange || "any";
  els.minViews.value = f.minViews || "";
  els.minSubs.value = f.minSubs || "";
  els.maxSubs.value = f.maxSubs || "";
  els.sortBy.value = f.sortBy || "ratio";
  syncDurationState();

  document.querySelectorAll(".lang-check").forEach((c) => { c.checked = false; });
  (f.langCodes || []).forEach((lc) => {
    const sel = [...document.querySelectorAll(".lang-check")].find((c) => c.dataset.lang === lc.lang && (c.dataset.region || "") === (lc.region || ""));
    if (sel) sel.checked = true;
  });

  state.query = f.query || "";
  state.contentType = f.contentType || "videos";
  state.durationRange = f.durationRange || "any";
  state.publishedFilter = f.publishedFilter || "any";
  state.minViews = f.minViews || 0;
  state.minSubs = f.minSubs || 0;
  state.maxSubs = f.maxSubs || 0;
  state.sortBy = f.sortBy || "ratio";

  const ls = getLangSelection();
  state.langs = ls.langs;
  state.primaryLang = ls.primaryLang;
  state.primaryRegion = ls.primaryRegion;
  state.pool = (version.results || []).map((r) => ({ ...r, related: undefined, _loadingRelated: false }));
  state.shownVideoIds = new Set(version.shownIds && version.shownIds.length ? version.shownIds : state.pool.map((p) => p.id));
  state.nextPageToken = version.nextPageToken || null;
  state.exhausted = version.exhausted ?? true;
  state.displayCount = Math.min(state.pool.length, DISPLAY_STEP);
  activateTab("tabSearch");
  renderAll();
  updateShowMore();
}

function formatFiltersSummary(f) {
  const langs = (f.langCodes || []).map((l) => l.lang + (l.region ? `-${l.region}` : "")).join(", ") || "—";
  return [
    escapeHtml(f.contentType || "videos"),
    pubLabel(f.publishedFilter || "any"),
    `subs ${numberFmt.format(f.minSubs || 0)}–${f.maxSubs ? numberFmt.format(f.maxSubs) : "∞"}`,
    `views ≥ ${numberFmt.format(f.minViews || 0)}`,
    escapeHtml(langs)
  ].join(" · ");
}

function renderHistory() {
  if (!state.user) {
    els.historyList.innerHTML = `<p class="history-empty">Inicia sesion para ver tu historial.</p>`;
    return;
  }
  if (!state.historySheetsUrl) {
    els.historyList.innerHTML = `<p class="history-empty">Configura la URL de Sheets en Ajustes para cargar el historial.</p>`;
    return;
  }
  if (!state.historyLoaded) {
    els.historyList.innerHTML = `<p class="history-empty">Cargando historial...</p>`;
    return;
  }
  if (!historyGroups.length) {
    els.historyList.innerHTML = `<p class="history-empty">Aun no hay busquedas guardadas.</p>`;
    return;
  }

  els.historyList.innerHTML = historyGroups.map((group) => {
    const latest = (group.versions || [])[0];
    const versionsHtml = (group.versions || []).map((v) => `<div class="history-version-item">
      <div class="history-version-main">
        <div class="history-version-title">${formatDateTime(v.lastRunAt)}</div>
        <div class="history-version-meta">${formatFiltersSummary(v.filters || {})} · ${numberFmt.format(v.count || 0)} resultado(s)${v.runCount > 1 ? ` · repetida ${numberFmt.format(v.runCount)} veces` : ""}</div>
      </div>
      <div class="history-actions"><button class="ghost" data-load-version="${v.id}" type="button">Cargar</button></div>
    </div>`).join("");

    return `<div class="history-group">
      <div class="history-item">
        <div class="history-main">
          <button class="history-query-btn" data-load-latest="${group.id}" type="button">${escapeHtml(group.query || "(sin consulta)")}</button>
          <div class="history-meta">Ultima: ${formatDateTime(latest?.lastRunAt || group.updatedAt)} · ${numberFmt.format((group.versions || []).length)} version(es) · ${numberFmt.format(latest?.count || 0)} resultado(s)</div>
        </div>
        <div class="history-actions">
          <button class="ghost" data-load-latest="${group.id}" type="button">Cargar ultima</button>
          <button class="ghost danger" data-del-group="${group.id}" type="button">Borrar</button>
        </div>
      </div>
      <details class="history-versions"><summary>Ver versiones</summary><div class="history-version-list">${versionsHtml}</div></details>
    </div>`;
  }).join("");
}

function restoreHistoryVersion(versionId) {
  const found = findHistoryVersionById(versionId);
  if (!found) return;
  loadVersionIntoSearch(found.version);
  setStatus(`Busqueda restaurada del historial · ${numberFmt.format(found.version.count || 0)} resultado(s) sin consumir cuota.`);
}

function restoreLatestFromGroup(groupId) {
  const group = historyGroups.find((g) => String(g.id) === String(groupId));
  if (!group || !(group.versions || []).length) return;
  restoreHistoryVersion(group.versions[0].id);
}

async function deleteHistoryGroup(id) {
  historyGroups = historyGroups.filter((group) => String(group.id) !== String(id));
  renderHistory();
  try {
    await saveRemoteHistory(new Date().toISOString());
  } catch (err) {
    setStatus(`No se pudo borrar del historial remoto: ${err.message}`, true);
  }
}

async function clearAllHistory() {
  if (!state.user || !state.historySheetsUrl || !confirm("Borrar todo el historial de tu cuenta?")) return;
  historyGroups = [];
  renderHistory();
  historyUpdatedAt = new Date().toISOString();
  try {
    await callApi(API.history, { updatedAt: historyUpdatedAt }, { method: "DELETE" });
    setStatus("Historial borrado correctamente.");
  } catch (err) {
    setStatus(`No se pudo borrar el historial remoto: ${err.message}`, true);
    await loadRemoteHistory();
  }
}

els.historyList.addEventListener("click", (ev) => {
  const latest = ev.target.closest("[data-load-latest]");
  const version = ev.target.closest("[data-load-version]");
  const delGroup = ev.target.closest("[data-del-group]");
  if (latest) restoreLatestFromGroup(latest.dataset.loadLatest);
  else if (version) restoreHistoryVersion(version.dataset.loadVersion);
  else if (delGroup) void deleteHistoryGroup(delGroup.dataset.delGroup);
});

els.clearHistoryBtn.addEventListener("click", clearAllHistory);

els.form.addEventListener("submit", (e) => {
  e.preventDefault();
  startNewSearch();
});

els.showMoreBtn.addEventListener("click", showMore);

function syncStateFromInputs() {
  const lsel = getLangSelection();
  state.query = els.query.value.trim();
  state.contentType = els.contentType.value;
  state.durationRange = els.durationRange.value;
  state.publishedFilter = els.publishedFilter.value;
  state.minViews = parseInt(els.minViews.value, 10) || 0;
  state.minSubs = parseInt(els.minSubs.value, 10) || 0;
  state.maxSubs = parseInt(els.maxSubs.value, 10) || 0;
  state.sortBy = els.sortBy.value;
  state.langs = lsel.langs;
  state.primaryLang = lsel.primaryLang;
  state.primaryRegion = lsel.primaryRegion;
}

async function startNewSearch() {
  await historyBootstrapPromise;
  if (!state.user) {
    activateTab("tabSettings");
    return setStatus("Inicia sesion para buscar y guardar historial.", true);
  }
  if (!state.historySheetsUrl) {
    activateTab("tabSettings");
    return setStatus("Configura la URL de Sheets en Ajustes.", true);
  }
  if (!state.apiKey) {
    activateTab("tabSettings");
    return setStatus("Configura tu API Key en Ajustes.", true);
  }
  if (!els.query.value.trim()) return setStatus("Escribe algo para buscar.", true);

  syncStateFromInputs();
  state.nextPageToken = null;
  state.exhausted = false;
  state.shownVideoIds.clear();
  state.pool = [];
  state.displayCount = 0;
  els.results.innerHTML = "";
  els.resultsHeader.hidden = true;
  els.showMoreBtn.hidden = true;

  const snapshot = buildCurrentSearchSnapshot();
  const cached = findHistoryVersionBySignature(snapshot.signature);
  if (cached) {
    const persisted = persistHistorySnapshot(snapshot, {}, { bumpRun: true });
    await persisted.savePromise;
    const refreshed = findHistoryVersionBySignature(snapshot.signature);
    if (refreshed) loadVersionIntoSearch(refreshed.version);
    setStatus("Busqueda cargada desde tu cuenta · no consumio cuota.");
    return;
  }

  runInitialSearch();
}

async function runInitialSearch() {
  toggleLoading(true);
  try {
    await fetchRound();
    state.displayCount = Math.min(state.pool.length, DISPLAY_STEP);
    renderAll();
    setStatus(state.pool.length === 0
      ? (state.exhausted ? "No se encontraron resultados que cumplan el filtro." : `Sin coincidencias en los primeros ${ROUND_SCAN_HINT} resultados. Pulsa Mostrar mas para seguir buscando.`)
      : `Encontrados ${state.pool.length} resultado(s) en este lote.`);
    await updateCurrentHistorySnapshot();
    updateShowMore();
  } catch (err) {
    console.error(err);
    setStatus(`Error: ${err.message}`, true);
  } finally {
    toggleLoading(false);
  }
}

async function fetchRound() {
  const data = await callApi(API.search, buildSearchPayload(state.nextPageToken));
  addQuota(data.quotaCost);
  state.nextPageToken = data.nextPageToken || null;
  state.exhausted = !!data.exhausted;
  let added = 0;

  (data.results || []).forEach((r) => {
    if (state.shownVideoIds.has(r.id)) return;
    state.shownVideoIds.add(r.id);
    state.pool.push({ ...r, related: undefined, _loadingRelated: false });
    added++;
  });
  return added;
}

async function showMore() {
  if (state.displayCount < state.pool.length) {
    state.displayCount = Math.min(state.pool.length, state.displayCount + DISPLAY_STEP);
    renderAll();
    updateShowMore();
    return;
  }
  if (!state.exhausted) {
    toggleLoading(true);
    try {
      const before = state.pool.length;
      const added = await fetchRound();
      state.displayCount = Math.min(state.pool.length, state.displayCount + DISPLAY_STEP);
      renderAll();
      setStatus(added > 0 ? `Cargados ${state.pool.length - before} resultado(s) mas.` : "No hubo nuevas coincidencias en este lote.");
      await updateCurrentHistorySnapshot();
      updateShowMore();
    } catch (err) {
      console.error(err);
      setStatus(`Error: ${err.message}`, true);
    } finally {
      toggleLoading(false);
    }
  }
}

function updateShowMore() {
  const hayPool = state.displayCount < state.pool.length;
  const hayPaginas = !state.exhausted;
  els.showMoreBtn.hidden = !(hayPool || hayPaginas);
  els.showMoreBtn.textContent = hayPool ? `Mostrar mas (${state.pool.length - state.displayCount} en memoria)` : "Buscar mas (consume cuota)";
}

async function fetchRelated(video) {
  if (!state.historySheetsUrl) throw new Error("Configura la URL de Sheets en Ajustes.");
  const data = await callApi(API.related, {
    apiKey: state.apiKey,
    videoId: video.id,
    title: video.title,
    langs: state.langs,
    primaryLang: state.primaryLang,
    primaryRegion: state.primaryRegion
  });
  addQuota(data.quotaCost);
  return data.related || [];
}

els.results.addEventListener("click", async (e) => {
  const btn = e.target.closest(".related-btn");
  if (!btn) return;
  const video = state.pool.find((v) => v.id === btn.dataset.id);
  if (!video || video._loadingRelated) return;
  video._loadingRelated = true;
  renderAll();
  try {
    video.related = await fetchRelated(video);
  } catch (err) {
    console.error(err);
    video.related = [];
  } finally {
    video._loadingRelated = false;
    renderAll();
  }
});

function renderAll() {
  const sorted = [...state.pool];
  if (state.sortBy === "views") sorted.sort((a, b) => b.views - a.views);
  else sorted.sort((a, b) => b.ratio - a.ratio);
  const visible = sorted.slice(0, state.displayCount);
  els.results.innerHTML = "";
  visible.forEach((v) => els.results.appendChild(renderCard(v)));
  const has = state.pool.length > 0;
  els.resultsHeader.hidden = !has;
  els.resultsCount.textContent = has ? `Mostrando ${visible.length} de ${state.pool.length} en memoria` : "";
}

function renderCard(v) {
  const card = document.createElement("article");
  card.className = "card";
  const videoUrl = `https://www.youtube.com/watch?v=${v.id}`;
  let relatedHtml;
  if (v._loadingRelated) {
    relatedHtml = `<div class="related"><span class="spinner"></span>Buscando relacionados...</div>`;
  } else if (Array.isArray(v.related)) {
    relatedHtml = v.related.length === 0
      ? `<div class="related"><span class="related-empty">Sin relacionados con +1.000 vistas.</span></div>`
      : `<div class="related"><div class="related-title">Top ${v.related.length} relacionados (por ratio)</div><ul class="related-list">${v.related.map((r) => `<li><span class="r-ratio">${formatRatio(r.ratio)}</span><a href="https://www.youtube.com/watch?v=${r.id}" target="_blank" rel="noopener">${escapeHtml(r.title)}</a></li>`).join("")}</ul></div>`;
  } else {
    relatedHtml = `<div class="related"><button type="button" class="related-btn" data-id="${v.id}">★ Ver relacionados (Top 20 por ratio)</button></div>`;
  }

  card.innerHTML = `
    <a class="thumb-wrap" href="${videoUrl}" target="_blank" rel="noopener">
      <img src="${v.thumbnail}" alt="" loading="lazy" />
      <span class="thumb-ratio">${formatRatio(v.ratio)}</span>
      <span class="thumb-duration">${formatDuration(v.durationSec)}</span>
    </a>
    <div class="card-body">
      <h3 class="card-title"><a href="${videoUrl}" target="_blank" rel="noopener">${escapeHtml(v.title)}</a></h3>
      <span class="card-channel">${escapeHtml(v.channelTitle)}</span>
      <div class="card-stats">
        <span class="stat">👁️ <b>${numberFmt.format(v.views)}</b> vistas</span>
        <span class="stat">👥 ${numberFmt.format(v.subs)} subs</span>
        <span class="stat">📈 ratio <b>${formatRatio(v.ratio)}</b></span>
      </div>
      <span class="card-date">📅 ${formatDate(v.publishedAt)}</span>
      ${relatedHtml}
    </div>`;
  return card;
}

function toggleLoading(isLoading) {
  state.loading = isLoading;
  els.searchBtn.disabled = isLoading;
  els.showMoreBtn.disabled = isLoading;
  if (isLoading) setStatus('<span class="spinner"></span> Buscando y analizando...');
}

renderKeyState();
renderHistoryUrlState();
renderAuthState();
syncDurationState();
loadQuota();
historyBootstrapPromise = bootstrapAccount();
