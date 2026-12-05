import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_THRESHOLDS as T, buildBaselineLists, baselineFloor, finalize, isHot, precheck, sizeClass, scoreAgainst, titleToQuery, tokens, jaccard, parseISODuration
} from "../lib/classify.js";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const daysAgo = (d) => new Date(NOW - d * 86400000).toISOString();
const monthsAgo = (m) => daysAgo(m * 30.44);

/** Canal con N videos largos de `views` vistas (con algo de ruido). */
function uploads(n, views, { short = false, startDay = 10 } = {}) {
  return Array.from({ length: n }, (_, i) => ({
    id: `b${i}`, views: Math.round(views * (0.8 + (i % 5) * 0.1)), publishedAt: daysAgo(startDay + i * 5), durationSec: short ? 40 : 600
  }));
}

function run(video, channel, uploadList) {
  const pre = precheck(video, channel, T, NOW, { contentType: "both" });
  if (pre.decision !== "needsBaseline") return pre;
  return finalize(video, pre, { ...channel, baseline: buildBaselineLists(uploadList, NOW, T) }, T, NOW);
}

test("canal de búsqueda: todos sus videos hacen 10× sus subs → no es outlier", () => {
  const channel = { subs: 5000, publishedAt: monthsAgo(30) };
  const video = { id: "v1", views: 60000, publishedAt: daysAgo(20), durationSec: 600 };
  const r = run(video, channel, uploads(30, 50000));
  assert.equal(r.decision, "reject");
});

test("grande: más de 50k subs y 8× su mediana", () => {
  const channel = { subs: 200000, publishedAt: monthsAgo(60) };
  const video = { id: "v1", views: 800000, publishedAt: daysAgo(15), durationSec: 900 };
  const r = run(video, channel, uploads(30, 100000));
  assert.equal(r.decision, "outlier");
  assert.equal(r.cls, "grande");
  assert.deepEqual(r.tags, []);
  assert.ok(r.score > 7 && r.z > 2.5);
});

test("grande con vistas por debajo de sus subs → descartado aunque supere su media", () => {
  const channel = { subs: 500000, publishedAt: monthsAgo(60) };
  const video = { id: "v1", views: 90000, publishedAt: daysAgo(15), durationSec: 900 };
  const r = run(video, channel, uploads(30, 20000));
  assert.equal(r.decision, "reject");
  assert.match(r.reason, /suscriptores/);
});

test("mediano con vistas por debajo de sus subs → descartado", () => {
  const channel = { subs: 45000, publishedAt: monthsAgo(30), firstUploadAt: monthsAgo(24) };
  const video = { id: "v1", views: 40000, publishedAt: daysAgo(12), durationSec: 700 };
  const r = run(video, channel, uploads(30, 8000));
  assert.equal(r.decision, "reject");
  assert.match(r.reason, /suscriptores/);
});

test("la media del canal por debajo de sus subs ya no descarta: pequeño con etiqueta nuevo", () => {
  const channel = { subs: 15000, publishedAt: monthsAgo(4), firstUploadAt: monthsAgo(4) };
  const video = { id: "v1", views: 90000, publishedAt: daysAgo(12), durationSec: 700 };
  const r = run(video, channel, uploads(20, 8000));
  assert.equal(r.decision, "outlier");
  assert.equal(r.cls, "pequeno");
  assert.deepEqual(r.tags, ["nuevo"]);
});

test("pequeño con más de 6 meses entra sin etiqueta nuevo", () => {
  const channel = { subs: 6000, publishedAt: monthsAgo(30), firstUploadAt: monthsAgo(24) };
  const video = { id: "v1", views: 90000, publishedAt: daysAgo(12), durationSec: 700 };
  const r = run(video, channel, uploads(30, 8000));
  assert.equal(r.decision, "outlier");
  assert.equal(r.cls, "pequeno");
  assert.deepEqual(r.tags, []);
});

test("mediano nuevo: 30k subs y 2 meses publicando", () => {
  const channel = { subs: 30000, publishedAt: monthsAgo(2), firstUploadAt: monthsAgo(2) };
  const video = { id: "v1", views: 90000, publishedAt: daysAgo(12), durationSec: 700 };
  const r = run(video, channel, uploads(20, 8000));
  assert.equal(r.decision, "outlier");
  assert.equal(r.cls, "mediano");
  assert.deepEqual(r.tags, ["nuevo"]);
});

test("clase por tamaño y pisos escalonados de línea base", () => {
  assert.equal(sizeClass(999, T), "emergente");
  assert.equal(sizeClass(1000, T), "pequeno");
  assert.equal(sizeClass(20000, T), "pequeno");
  assert.equal(sizeClass(20001, T), "mediano");
  assert.equal(sizeClass(50001, T), "grande");
  assert.deepEqual(["emergente", "pequeno", "mediano", "grande"].map((c) => baselineFloor(c, T)), [1000, 2000, 3000, 3000]);
});

test("pequeño con línea base de 2.500 entra (piso 2.000); mediano con la misma se descarta (piso 3.000)", () => {
  const video = { id: "v1", views: 40000, publishedAt: daysAgo(15), durationSec: 900 };
  const small = run(video, { subs: 8000, publishedAt: monthsAgo(40) }, uploads(30, 2500));
  assert.equal(small.decision, "outlier");
  assert.equal(small.cls, "pequeno");
  const mid = run(video, { subs: 25000, publishedAt: monthsAgo(40) }, uploads(30, 2500));
  assert.equal(mid.decision, "reject");
  assert.match(mid.reason, /línea base baja/);
});

test("10× o más entra aunque la z no llegue (canal muy irregular) y se marca mega", () => {
  // Canal con vistas muy dispersas: la z queda baja, pero el video hace 12× su mediana.
  const list = Array.from({ length: 30 }, (_, i) => ({ id: `b${i}`, views: [800, 3000, 15000, 60000][i % 4], publishedAt: daysAgo(10 + i * 5), durationSec: 600 }));
  const channel = { subs: 30000, publishedAt: monthsAgo(40) };
  const median = [...list.map((u) => u.views)].sort((a, b) => a - b)[15];
  const video = { id: "v1", views: median * 12, publishedAt: daysAgo(15), durationSec: 900 };
  const r = run(video, channel, list);
  assert.equal(r.decision, "outlier");
  assert.ok(r.z < T.minZ, `z ${r.z}`);
  assert.equal(r.mega, true);
});

test("línea base por debajo del piso de su clase → descartado", () => {
  const channel = { subs: 30000, publishedAt: monthsAgo(40) };
  const video = { id: "v1", views: 40000, publishedAt: daysAgo(15), durationSec: 900 };
  const r = run(video, channel, uploads(30, 2000));
  assert.equal(r.decision, "reject");
  assert.match(r.reason, /línea base baja/);
});

test("filtro gratis: menos de 3× el piso de su clase se descarta sin pedir línea base", () => {
  const r = precheck({ id: "v", views: 5900, publishedAt: daysAgo(15), durationSec: 600 }, { subs: 2000, publishedAt: monthsAgo(40) }, T, NOW);
  assert.equal(r.decision, "reject");
  const mid = precheck({ id: "v", views: 8000, publishedAt: daysAgo(15), durationSec: 600 }, { subs: 25000, publishedAt: monthsAgo(40) }, T, NOW);
  assert.equal(mid.decision, "reject");
});

test("video viejo (> 180 días) se descarta", () => {
  const r = precheck({ id: "v", views: 1e6, publishedAt: daysAgo(400), durationSec: 600 }, { subs: 3000, publishedAt: monthsAgo(6) }, T, NOW);
  assert.equal(r.decision, "reject");
});

test("video demasiado reciente (< 7 días) se descarta", () => {
  const r = precheck({ id: "v", views: 1e6, publishedAt: daysAgo(2), durationSec: 600 }, { subs: 3000, publishedAt: monthsAgo(6) }, T, NOW);
  assert.equal(r.decision, "reject");
});

test("emergente: 300 subs, 150k vistas y línea base de 2.000", () => {
  const r = run({ id: "v", views: 150000, publishedAt: daysAgo(20), durationSec: 600 }, { subs: 300, publishedAt: monthsAgo(3) }, uploads(8, 2000));
  assert.equal(r.decision, "outlier");
  assert.equal(r.cls, "emergente");
});

test("emergente con línea base menor de 1.000 vistas → descartado", () => {
  const r = run({ id: "v", views: 150000, publishedAt: daysAgo(20), durationSec: 600 }, { subs: 300, publishedAt: monthsAgo(3) }, uploads(8, 400));
  assert.equal(r.decision, "reject");
});

test("emergente con un solo video no se puede comprobar → descartado", () => {
  const r = run({ id: "v", views: 150000, publishedAt: daysAgo(20), durationSec: 600 }, { subs: 300, publishedAt: monthsAgo(3) }, uploads(1, 5000));
  assert.equal(r.decision, "reject");
});

test("canal sin monetizar con menos de 100k vistas no entra", () => {
  const r = precheck({ id: "v", views: 90000, publishedAt: daysAgo(20), durationSec: 600 }, { subs: 300, publishedAt: monthsAgo(3) }, T, NOW);
  assert.equal(r.decision, "reject");
});

test("etiqueta nuevo: primer video hace 4 meses aunque la cuenta es de 2018", () => {
  const channel = { subs: 6000, publishedAt: monthsAgo(96), firstUploadAt: monthsAgo(4) };
  const video = { id: "v1", views: 90000, publishedAt: daysAgo(12), durationSec: 700 };
  const r = run(video, channel, uploads(20, 8000));
  assert.equal(r.decision, "outlier");
  assert.equal(r.cls, "pequeno");
  assert.deepEqual(r.tags, ["nuevo"]);
});

test("mediano: 30k subs y publicando desde hace 2 años", () => {
  const channel = { subs: 30000, publishedAt: monthsAgo(30), firstUploadAt: monthsAgo(24) };
  const video = { id: "v1", views: 90000, publishedAt: daysAgo(12), durationSec: 700 };
  const r = run(video, channel, uploads(30, 8000));
  assert.equal(r.decision, "outlier");
  assert.equal(r.cls, "mediano");
});

test("pequeño con pocos videos usa el respaldo vistas/subs", () => {
  const channel = { subs: 2000, publishedAt: monthsAgo(4) };
  const video = { id: "v1", views: 20000, publishedAt: daysAgo(12), durationSec: 700 };
  const r = run(video, channel, uploads(4, 4000));
  assert.equal(r.decision, "outlier");
  assert.equal(r.basis, "subs");
});

test("canal en racha por crecimiento de suscriptores", () => {
  assert.equal(isHot({ subs: 12000, subs7d: 10000, subs30d: null }, T), true);
  assert.equal(isHot({ subs: 10100, subs7d: 10000, subs30d: 9800 }, T), false);
  assert.equal(isHot({ subs: 3000, subs7d: null, subs30d: 2400 }, T), true);
  assert.equal(isHot({ subs: 500, subs7d: 300, subs30d: null }, T), true);
});

test("shorts y largos no se mezclan en la línea base", () => {
  const list = [...uploads(30, 1000, { short: true }), ...uploads(30, 100000)];
  const lists = buildBaselineLists(list, NOW, T);
  assert.equal(lists.short.length, 30);
  assert.equal(lists.long.length, 30);
  const s = scoreAgainst({ id: "x", views: 150000 }, lists.long, T);
  assert.ok(s.score < 3, "un largo de 150k no es outlier en canal de largos de 100k");
});

test("la línea base excluye al propio video", () => {
  const list = buildBaselineLists([...uploads(10, 1000), { id: "v1", views: 1e6, publishedAt: daysAgo(30), durationSec: 600 }], NOW, T).long;
  const s = scoreAgainst({ id: "v1", views: 1e6 }, list, T);
  assert.equal(s.n, 10);
});

test("filtro de formato", () => {
  const ch = { subs: 300, publishedAt: monthsAgo(3) };
  const shortVid = { id: "s", views: 300000, publishedAt: daysAgo(20), durationSec: 30 };
  assert.equal(precheck(shortVid, ch, T, NOW, { contentType: "videos" }).decision, "reject");
  assert.equal(precheck(shortVid, ch, T, NOW, { contentType: "shorts" }).decision, "needsBaseline");
});

test("utilidades de texto y duración", () => {
  assert.equal(titleToQuery("I Tried #Fitness 💪 | (Shocking)"), "I Tried Shocking");
  assert.ok(jaccard(tokens("Cómo invertir en ETFs en 2026"), tokens("como invertir en etfs facil")) >= 0.5);
  assert.equal(parseISODuration("PT1H2M3S"), 3723);
  assert.equal(parseISODuration("P1DT1S"), 86401);
});

// --- Éxitos sueltos --------------------------------------------------------

/** Canal irregular: `n` videos de ~1.300 vistas cada 3 días y `hits` éxitos de 90k entre ellos. */
function irregular(n, hits, { every = 3 } = {}) {
  return Array.from({ length: n }, (_, i) => ({
    id: `b${i}`, views: i % 7 === 3 && i / 7 < hits ? 90000 : 1000 + (i % 5) * 150, publishedAt: daysAgo(8 + i * every), durationSec: 900
  }));
}

test("éxitos sueltos: línea base bajo el piso y 3 éxitos recientes contando el encontrado", () => {
  const channel = { subs: 14000, publishedAt: monthsAgo(7), firstUploadAt: monthsAgo(6.5) };
  const video = { id: "v1", views: 90000, publishedAt: daysAgo(15), durationSec: 900 };
  const r = run(video, channel, irregular(30, 2));
  assert.equal(r.decision, "outlier");
  assert.equal(r.cls, "pequeno");
  assert.deepEqual(r.tags, ["exitos_sueltos"]);
  assert.equal(r.hits, 3);
});

test("éxitos sueltos: con solo 2 éxitos se descarta", () => {
  const channel = { subs: 14000, publishedAt: monthsAgo(24) };
  const video = { id: "v1", views: 90000, publishedAt: daysAgo(15), durationSec: 900 };
  const r = run(video, channel, irregular(30, 1));
  assert.equal(r.decision, "reject");
  assert.match(r.reason, /línea base baja .*2 éxitos/);
});

test("éxitos sueltos: los éxitos de hace más de 90 días no cuentan", () => {
  const channel = { subs: 14000, publishedAt: monthsAgo(24) };
  const video = { id: "v1", views: 90000, publishedAt: daysAgo(15), durationSec: 900 };
  const r = run(video, channel, irregular(30, 2, { every: 30 })); // los éxitos quedan a 98 y 308 días
  assert.equal(r.decision, "reject");
});

test("éxitos sueltos: línea base por debajo de 1.000 no entra", () => {
  const channel = { subs: 5000, publishedAt: monthsAgo(24) };
  const video = { id: "v1", views: 90000, publishedAt: daysAgo(15), durationSec: 900 };
  const list = irregular(30, 3).map((u) => (u.views < 5000 ? { ...u, views: 500 } : u));
  const r = run(video, channel, list);
  assert.equal(r.decision, "reject");
  assert.match(r.reason, /línea base baja \(500/);
});

test("éxitos sueltos: canal con menos de 10 videos y un video de 20k que supera sus subs", () => {
  const channel = { subs: 15000, publishedAt: monthsAgo(24) };
  const video = { id: "v1", views: 40000, publishedAt: daysAgo(12), durationSec: 700 };
  const r = run(video, channel, uploads(6, 30000));
  assert.equal(r.decision, "outlier");
  assert.equal(r.cls, "pequeno");
  assert.deepEqual(r.tags, ["exitos_sueltos"]);
  const low = run({ ...video, views: 12000 }, channel, uploads(6, 30000));
  assert.equal(low.decision, "reject");
  const belowMedian = run({ ...video, views: 25000 }, { ...channel, subs: 5000 }, uploads(6, 30000));
  assert.equal(belowMedian.decision, "reject");
});

test("canales bloqueados: se normalizan como lista de { id, title }", async () => {
  const { normalizeSettings } = await import("../lib/workspace.js");
  assert.deepEqual(normalizeSettings({}).blockedChannels, []);
  assert.deepEqual(normalizeSettings({ blockedChannels: [{ id: "UC1", title: "X" }, null, { title: "sin id" }] }).blockedChannels, [{ id: "UC1", title: "X" }]);
});
