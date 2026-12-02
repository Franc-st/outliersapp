/**
 * Caché key-value + registro de resultados + cola de queries y corrida diaria (OUTLIERSAPP).
 * Desplegar como Web App (Ejecutar como: yo / Acceso: cualquiera).
 *
 * Soporta:
 *   - doGet  : ?action=get|queueList|dailyList&...         (lecturas; usado por Cloudflare)
 *   - doPost : { action: 'set' | 'log' | 'logBatch' | 'queueAdd' | 'queueUpdate' | 'importTitles', ... }
 *
 * Corrida diaria (ver DEPLOY.md):
 *   1. Script Properties: APP_URL, CRON_SECRET, USER_ID.
 *   2. Ejecutar una vez installDailyTrigger() desde el editor.
 *   3. runDaily() se ejecuta cada día y llama a APP_URL/api/cron/run-query una vez por query.
 */

const CACHE_SHEET = "cache";
const RESULTS_SHEET = "results";
const QUEUE_SHEET = "queries";
const DAILY_SHEET = "daily";
const TITLES_SHEET = "titles";

const RESULTS_HEADERS = ["id", "title", "channel", "views", "subs", "ratio", "url", "query", "savedAt", "categoryId"];
const QUEUE_HEADERS = ["id", "query", "normalized", "categoryId", "source", "status", "priority", "runs", "hits", "lastRunAt", "createdAt", "lastError"];
const DAILY_HEADERS = ["runDate", "id", "title", "channel", "views", "subs", "ratio", "url", "query", "categoryId", "source", "publishedAt", "thumbnail", "durationSec"];
const TITLES_HEADERS = ["title", "categoryId", "importedAt"];

const DEFAULT_DAILY_BUDGET = 9000;   // unidades de cuota YouTube por día para la corrida automática
const EST_QUERY_COST = 105;          // 1 página de search (100) + videos + channels
const MAX_RUN_MS = 4.5 * 60 * 1000;  // Apps Script corta a los 6 min
const SNOWBALL_PER_DAY = 15;         // títulos outlier que se re-encolan como queries cada día
const DEAD_QUERY_RUNS = 3;           // tras N corridas sin hits, la query pasa a "done"

function doGet(e) { return route(e.parameter, e.parameter.callback); }

function doPost(e) {
  let body = {};
  try { body = JSON.parse(e.postData.contents || "{}"); } catch (err) {}
  return route(body, null);
}

function route(p, callback) {
  let result;
  try {
    switch (p.action) {
      case "set": setKey(getCacheSheet(), p.key, p.value, p.exp); result = { ok: true }; break;
      case "get": result = { ok: true, value: getKey(getCacheSheet(), p.key) }; break;
      case "log": logBatch([p]); result = { ok: true }; break;
      case "logBatch": logBatch(p.items || []); result = { ok: true }; break;
      case "queueList": result = { ok: true, items: queueList() }; break;
      case "queueAdd": result = { ok: true, added: queueAdd(p.items || []) }; break;
      case "queueUpdate": queueUpdate(p); result = { ok: true }; break;
      case "importTitles": result = { ok: true, added: importTitles(p.titles || [], p.categoryId || "") }; break;
      case "dailyList": result = { ok: true, items: dailyList(Number(p.days) || 7), cronQuotaToday: getCronQuota_(quotaDay_()) }; break;
      default: result = { ok: false, error: "unknown action" };
    }
  } catch (err) { result = { ok: false, error: String(err) }; }

  const payload = JSON.stringify(result);
  const out = callback ? callback + "(" + payload + ")" : payload;
  return ContentService.createTextOutput(out)
    .setMimeType(callback ? ContentService.MimeType.JAVASCRIPT : ContentService.MimeType.JSON);
}

// ---- Sheets helpers --------------------------------------------------------

function getSheet_(name, headers) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let s = ss.getSheetByName(name);
  if (!s) { s = ss.insertSheet(name); s.appendRow(headers); return s; }
  // Añade columnas nuevas a hojas creadas por versiones anteriores
  const current = s.getRange(1, 1, 1, Math.max(s.getLastColumn(), 1)).getValues()[0];
  headers.forEach((h, i) => { if (!current[i]) s.getRange(1, i + 1).setValue(h); });
  return s;
}
function getCacheSheet() { return getSheet_(CACHE_SHEET, ["key", "value", "exp"]); }
function getResultsSheet() { return getSheet_(RESULTS_SHEET, RESULTS_HEADERS); }

function readObjects_(sheet, headers) {
  const last = sheet.getLastRow();
  if (last < 2) return [];
  const values = sheet.getRange(2, 1, last - 1, headers.length).getValues();
  return values.map((row, i) => {
    const o = { _row: i + 2 };
    headers.forEach((h, j) => { o[h] = row[j]; });
    return o;
  });
}

function findRow(sheet, key) {
  const last = sheet.getLastRow();
  if (last < 1) return -1;
  const keys = sheet.getRange(1, 1, last, 1).getValues();
  for (let i = 0; i < keys.length; i++) if (keys[i][0] === key) return i + 1;
  return -1;
}

function normalize_(q) { return String(q || "").trim().toLowerCase().replace(/\s+/g, " "); }

/** Evita que Sheets interprete texto del usuario como fórmula. */
function safeText_(v) { const t = String(v || ""); return /^[=+@]/.test(t) ? "'" + t : t; }

function isoOrEmpty_(v) { return v instanceof Date ? v.toISOString() : String(v || ""); }

// Día de cuota de YouTube: se reinicia a medianoche hora del Pacífico
function quotaDay_() { return Utilities.formatDate(new Date(), "America/Los_Angeles", "yyyy-MM-dd"); }

// ---- Caché -----------------------------------------------------------------

function setKey(sheet, key, value, exp) {
  const expNum = exp ? Number(exp) : 0;
  const row = findRow(sheet, key);
  if (row > 0) { sheet.getRange(row, 2).setValue(value); sheet.getRange(row, 3).setValue(expNum); }
  else { sheet.appendRow([key, value, expNum]); }
}
function getKey(sheet, key) {
  const row = findRow(sheet, key);
  if (row <= 0) return null;
  const vals = sheet.getRange(row, 2, 1, 2).getValues()[0];
  const value = vals[0]; const exp = Number(vals[1] || 0);
  if (exp && Date.now() > exp) { sheet.deleteRow(row); return null; }
  return value;
}

// ---- Log de resultados (en lote, con dedup por id) -------------------------

function logBatch(items) {
  if (!items || !items.length) return;
  const sheet = getResultsSheet();
  const last = sheet.getLastRow();
  const existing = {};
  if (last > 1) sheet.getRange(2, 1, last - 1, 1).getValues().forEach((r) => { existing[r[0]] = true; });
  const rows = [];
  items.forEach((p) => {
    if (p.id && !existing[p.id]) {
      existing[p.id] = true;
      rows.push([p.id, safeText_(p.title), safeText_(p.channel), Number(p.views || 0), Number(p.subs || 0), Number(p.ratio || 0), p.url || "", p.query || "", new Date(), String(p.categoryId || "")]);
    }
  });
  if (rows.length) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, RESULTS_HEADERS.length).setValues(rows);
}

// ---- Cola de queries disparadoras ------------------------------------------

function getQueueSheet_() { return getSheet_(QUEUE_SHEET, QUEUE_HEADERS); }

function queueList() {
  return readObjects_(getQueueSheet_(), QUEUE_HEADERS).map((q) => ({
    id: String(q.id), query: String(q.query), categoryId: String(q.categoryId || ""), source: String(q.source || ""),
    status: String(q.status || "active"), priority: Number(q.priority || 0), runs: Number(q.runs || 0), hits: Number(q.hits || 0),
    lastRunAt: isoOrEmpty_(q.lastRunAt), createdAt: isoOrEmpty_(q.createdAt), lastError: String(q.lastError || "")
  }));
}

/** items: [{ query, categoryId, source, priority }] — dedup por query normalizada + sector. */
function queueAdd(items) {
  const sheet = getQueueSheet_();
  const existing = {};
  readObjects_(sheet, QUEUE_HEADERS).forEach((q) => { existing[q.normalized + "|" + q.categoryId] = true; });
  const now = new Date();
  const rows = [];
  items.forEach((it) => {
    const query = String(it.query || "").trim().slice(0, 150);
    const norm = normalize_(query);
    const cat = String(it.categoryId || "");
    if (!norm || existing[norm + "|" + cat]) return;
    existing[norm + "|" + cat] = true;
    rows.push([Utilities.getUuid(), safeText_(query), norm, cat, String(it.source || "manual"), "active", Number(it.priority || 0), 0, 0, "", now, ""]);
  });
  if (rows.length) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, QUEUE_HEADERS.length).setValues(rows);
  return rows.length;
}

/** p: { id, status?, priority?, categoryId?, remove? } */
function queueUpdate(p) {
  const sheet = getQueueSheet_();
  const row = findRow(sheet, String(p.id));
  if (row <= 1) throw new Error("query no encontrada");
  if (p.remove) { sheet.deleteRow(row); return; }
  const col = (h) => QUEUE_HEADERS.indexOf(h) + 1;
  if (p.status) sheet.getRange(row, col("status")).setValue(String(p.status));
  if (p.priority !== undefined) sheet.getRange(row, col("priority")).setValue(Number(p.priority) || 0);
  if (p.categoryId !== undefined) sheet.getRange(row, col("categoryId")).setValue(String(p.categoryId));
}

function importTitles(titles, categoryId) {
  const clean = titles.map((t) => String(t || "").trim()).filter(Boolean);
  if (!clean.length) return 0;
  const sheet = getSheet_(TITLES_SHEET, TITLES_HEADERS);
  const now = new Date();
  sheet.getRange(sheet.getLastRow() + 1, 1, clean.length, TITLES_HEADERS.length)
    .setValues(clean.map((t) => [safeText_(t), categoryId, now]));
  return queueAdd(clean.map((t) => ({ query: titleToQuery_(t), categoryId: categoryId, source: "titles" })));
}

/** Convierte un título en query de búsqueda: sin hashtags, emojis ni ruido. */
function titleToQuery_(title) {
  return String(title || "")
    .replace(/#[\p{L}\p{N}_]+/gu, " ")
    .replace(/\p{Extended_Pictographic}/gu, " ")
    .replace(/[|•·【】\[\]()"“”]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
}

// ---- Resultados diarios ----------------------------------------------------

function getDailySheet_() { return getSheet_(DAILY_SHEET, DAILY_HEADERS); }

function dailyList(days) {
  const cutoff = Utilities.formatDate(new Date(Date.now() - days * 86400000), "America/Los_Angeles", "yyyy-MM-dd");
  return readObjects_(getDailySheet_(), DAILY_HEADERS)
    .map((r) => ({
      runDate: r.runDate instanceof Date ? Utilities.formatDate(r.runDate, "America/Los_Angeles", "yyyy-MM-dd") : String(r.runDate),
      id: String(r.id), title: String(r.title), channelTitle: String(r.channel), views: Number(r.views), subs: Number(r.subs),
      ratio: Number(r.ratio), query: String(r.query), categoryId: String(r.categoryId || ""), source: String(r.source || ""),
      publishedAt: isoOrEmpty_(r.publishedAt), thumbnail: String(r.thumbnail || ""), durationSec: Number(r.durationSec || 0)
    }))
    .filter((r) => r.runDate >= cutoff);
}

function getCronQuota_(day) { return Number(getKey(getCacheSheet(), "cronQuota:" + day) || 0); }
function setCronQuota_(day, units) { setKey(getCacheSheet(), "cronQuota:" + day, units, Date.now() + 3 * 86400000); }

// ---- Corrida diaria --------------------------------------------------------

function installDailyTrigger() {
  deleteTriggersFor_("runDaily");
  ScriptApp.newTrigger("runDaily").timeBased().everyDays(1).atHour(6).create();
}

function runDaily() { runDailyBatch_(); }

function continueDaily() {
  deleteTriggersFor_("continueDaily");
  runDailyBatch_();
}

function deleteTriggersFor_(fn) {
  ScriptApp.getProjectTriggers().forEach((t) => { if (t.getHandlerFunction() === fn) ScriptApp.deleteTrigger(t); });
}

function readSettings_(userId) {
  const raw = getKey(getCacheSheet(), "settings:" + userId);
  if (!raw) throw new Error("No hay ajustes guardados para USER_ID " + userId);
  return JSON.parse(raw);
}

function runDailyBatch_() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const appUrl = String(props.getProperty("APP_URL") || "").replace(/\/+$/, "");
    const secret = props.getProperty("CRON_SECRET");
    const userId = props.getProperty("USER_ID");
    if (!appUrl || !secret || !userId) throw new Error("Faltan Script Properties: APP_URL, CRON_SECRET, USER_ID");

    const settings = readSettings_(userId);
    if (!settings.apiKey) throw new Error("Falta la YouTube API Key en Ajustes de la app.");
    const daily = settings.daily || {};
    const budget = Number(daily.budget) || DEFAULT_DAILY_BUDGET;
    const day = quotaDay_();
    let used = getCronQuota_(day);

    const queue = pickQueue_(daily.categories || [], day);
    const seen = {};
    readObjects_(getDailySheet_(), DAILY_HEADERS).forEach((r) => { seen[r.id] = true; });

    const start = Date.now();
    let timedOut = false;
    for (let i = 0; i < queue.length; i++) {
      const q = queue[i];
      if (Date.now() - start > MAX_RUN_MS) { timedOut = true; break; }
      if (used + EST_QUERY_COST > budget) break;

      let res;
      try {
        res = callRunQuery_(appUrl, secret, settings, q);
      } catch (err) {
        const msg = String(err.message || err);
        if (/quota/i.test(msg)) { setCronQuota_(day, budget); break; }
        markQueueRun_(q, 0, msg);
        continue;
      }
      used += Number(res.quotaCost || 0);
      setCronQuota_(day, used);

      const fresh = (res.results || []).filter((r) => !seen[r.id]);
      fresh.forEach((r) => { seen[r.id] = true; });
      appendDaily_(fresh, q, day);
      markQueueRun_(q, fresh.length, "");
    }

    if (timedOut) {
      ScriptApp.newTrigger("continueDaily").timeBased().after(60 * 1000).create();
    } else {
      snowball_();
    }
  } finally {
    lock.releaseLock();
  }
}

/** Queries activas, sin ejecutar hoy, ordenadas por potencial y repartidas en round-robin por sector. */
function pickQueue_(categories, day) {
  const allowed = {};
  (categories || []).forEach((c) => { allowed[String(c)] = true; });
  const filterCats = (categories || []).length > 0;
  const runDay = (v) => v instanceof Date ? Utilities.formatDate(v, "America/Los_Angeles", "yyyy-MM-dd") : String(v || "").slice(0, 10);

  const rows = readObjects_(getQueueSheet_(), QUEUE_HEADERS).filter((q) =>
    String(q.status || "active") === "active" &&
    runDay(q.lastRunAt) !== day &&
    (!filterCats || !q.categoryId || allowed[String(q.categoryId)])
  );

  const score = (q) => {
    const runs = Number(q.runs || 0);
    return [runs === 0 ? 1 : 0, Number(q.priority || 0), runs ? Number(q.hits || 0) / runs : 0];
  };
  rows.sort((a, b) => {
    const sa = score(a), sb = score(b);
    for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return sb[i] - sa[i];
    return new Date(a.lastRunAt || 0) - new Date(b.lastRunAt || 0);
  });

  const buckets = {};
  const order = [];
  rows.forEach((q) => {
    const k = String(q.categoryId || "");
    if (!buckets[k]) { buckets[k] = []; order.push(k); }
    buckets[k].push(q);
  });
  const out = [];
  let added = true;
  while (added) {
    added = false;
    order.forEach((k) => { const q = buckets[k].shift(); if (q) { out.push(q); added = true; } });
  }
  return out;
}

function callRunQuery_(appUrl, secret, settings, q) {
  const res = UrlFetchApp.fetch(appUrl + "/api/cron/run-query", {
    method: "post",
    contentType: "application/json",
    headers: { "X-Cron-Secret": secret },
    payload: JSON.stringify({
      apiKey: settings.apiKey,
      query: q.query,
      videoCategoryId: String(q.categoryId || ""),
      filters: (settings.daily && settings.daily.filters) || {}
    }),
    muteHttpExceptions: true
  });
  let data = {};
  try { data = JSON.parse(res.getContentText()); } catch (err) {}
  if (res.getResponseCode() !== 200 || !data.ok) throw new Error(data.error || ("HTTP " + res.getResponseCode()));
  return data;
}

function appendDaily_(items, q, day) {
  if (!items.length) return;
  const sheet = getDailySheet_();
  const rows = items.map((r) => [
    day, r.id, safeText_(r.title), safeText_(r.channelTitle), Number(r.views || 0), Number(r.subs || 0), Number(Number(r.ratio || 0).toFixed(2)),
    "https://www.youtube.com/watch?v=" + r.id, safeText_(q.query), String(r.categoryId || q.categoryId || ""), String(q.source || ""),
    r.publishedAt || "", r.thumbnail || "", Number(r.durationSec || 0)
  ]);
  sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, DAILY_HEADERS.length).setValues(rows);
}

function markQueueRun_(q, hits, error) {
  const sheet = getQueueSheet_();
  const col = (h) => QUEUE_HEADERS.indexOf(h) + 1;
  const runs = Number(q.runs || 0) + 1;
  const totalHits = Number(q.hits || 0) + hits;
  sheet.getRange(q._row, col("runs")).setValue(runs);
  sheet.getRange(q._row, col("hits")).setValue(totalHits);
  sheet.getRange(q._row, col("lastRunAt")).setValue(new Date());
  sheet.getRange(q._row, col("lastError")).setValue(error || "");
  if (runs >= DEAD_QUERY_RUNS && totalHits === 0) sheet.getRange(q._row, col("status")).setValue("done");
}

/** Bola de nieve: los mejores títulos outlier (corrida diaria + búsquedas manuales) vuelven a la cola como queries. */
function snowball_() {
  const candidates = [];
  dailyList(2).forEach((r) => candidates.push({ title: r.title, ratio: r.ratio, categoryId: r.categoryId }));
  readObjects_(getResultsSheet(), RESULTS_HEADERS).forEach((r) =>
    candidates.push({ title: String(r.title), ratio: Number(r.ratio), categoryId: String(r.categoryId || "") }));
  candidates.sort((a, b) => b.ratio - a.ratio);
  const items = [];
  const seen = {};
  for (let i = 0; i < candidates.length && items.length < SNOWBALL_PER_DAY * 3; i++) {
    const query = titleToQuery_(candidates[i].title);
    const k = normalize_(query);
    if (!k || seen[k]) continue;
    seen[k] = true;
    items.push({ query: query, categoryId: candidates[i].categoryId, source: "results" });
  }
  // queueAdd descarta los ya encolados; nos quedamos con los primeros SNOWBALL_PER_DAY nuevos
  const existing = {};
  readObjects_(getQueueSheet_(), QUEUE_HEADERS).forEach((q) => { existing[q.normalized + "|" + q.categoryId] = true; });
  return queueAdd(items.filter((it) => !existing[normalize_(it.query) + "|" + it.categoryId]).slice(0, SNOWBALL_PER_DAY));
}
