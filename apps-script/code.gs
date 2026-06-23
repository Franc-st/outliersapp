/**
 * Caché key-value + registro de resultados (Buscador YouTube).
 * Desplegar como Web App (Ejecutar como: yo / Acceso: cualquiera).
 *
 * Soporta:
 *   - doGet  : ?action=get&key=...   (lectura de caché; usado por el Worker)
 *   - doPost : { action: 'set' | 'log' | 'logBatch', ... }  (escrituras)
 */

const CACHE_SHEET = "cache";
const RESULTS_SHEET = "results";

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
      default: result = { ok: false, error: "unknown action" };
    }
  } catch (err) { result = { ok: false, error: String(err) }; }

  const payload = JSON.stringify(result);
  const out = callback ? callback + "(" + payload + ")" : payload;
  return ContentService.createTextOutput(out)
    .setMimeType(callback ? ContentService.MimeType.JAVASCRIPT : ContentService.MimeType.JSON);
}

// ---- Sheets helpers --------------------------------------------------------

function getCacheSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let s = ss.getSheetByName(CACHE_SHEET);
  if (!s) { s = ss.insertSheet(CACHE_SHEET); s.appendRow(["key", "value", "exp"]); }
  return s;
}
function getResultsSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let s = ss.getSheetByName(RESULTS_SHEET);
  if (!s) { s = ss.insertSheet(RESULTS_SHEET); s.appendRow(["id", "title", "channel", "views", "subs", "ratio", "url", "query", "savedAt"]); }
  return s;
}
function findRow(sheet, key) {
  const last = sheet.getLastRow();
  if (last < 1) return -1;
  const keys = sheet.getRange(1, 1, last, 1).getValues();
  for (let i = 0; i < keys.length; i++) if (keys[i][0] === key) return i + 1;
  return -1;
}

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
      rows.push([p.id, p.title || "", p.channel || "", Number(p.views || 0), Number(p.subs || 0), Number(p.ratio || 0), p.url || "", p.query || "", new Date()]);
    }
  });
  if (rows.length) sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, 9).setValues(rows);
}