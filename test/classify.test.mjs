import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_THRESHOLDS as T, buildBaselineLists, finalize, precheck, scoreAgainst, titleToQuery, tokens, jaccard, parseISODuration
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
  return finalize(video, pre, buildBaselineLists(uploadList, NOW, T), T);
}

test("canal de búsqueda: todos sus videos hacen 10× sus subs → no es outlier", () => {
  const channel = { subs: 5000, publishedAt: monthsAgo(30) };
  const video = { id: "v1", views: 60000, publishedAt: daysAgo(20), durationSec: 600 };
  const r = run(video, channel, uploads(30, 50000));
  assert.equal(r.decision, "reject");
});

test("consolidado real: 8× su mediana y supera a su audiencia", () => {
  const channel = { subs: 200000, publishedAt: monthsAgo(60) };
  const video = { id: "v1", views: 800000, publishedAt: daysAgo(15), durationSec: 900 };
  const r = run(video, channel, uploads(30, 100000));
  assert.equal(r.decision, "outlier");
  assert.equal(r.cls, "consolidado");
  assert.ok(r.score > 7 && r.z > 2.5);
});

test("consolidado con vistas por debajo de sus subs → descartado sin gastar línea base", () => {
  const channel = { subs: 500000, publishedAt: monthsAgo(60) };
  const video = { id: "v1", views: 300000, publishedAt: daysAgo(15), durationSec: 900 };
  const r = precheck(video, channel, T, NOW);
  assert.equal(r.decision, "reject");
});

test("video viejo (> 180 días) se descarta", () => {
  const r = precheck({ id: "v", views: 1e6, publishedAt: daysAgo(400), durationSec: 600 }, { subs: 3000, publishedAt: monthsAgo(6) }, T, NOW);
  assert.equal(r.decision, "reject");
});

test("video demasiado reciente (< 7 días) se descarta", () => {
  const r = precheck({ id: "v", views: 1e6, publishedAt: daysAgo(2), durationSec: 600 }, { subs: 3000, publishedAt: monthsAgo(6) }, T, NOW);
  assert.equal(r.decision, "reject");
});

test("emergente: 300 subs y 250k vistas", () => {
  const r = precheck({ id: "v", views: 250000, publishedAt: daysAgo(20), durationSec: 600 }, { subs: 300, publishedAt: monthsAgo(3) }, T, NOW);
  assert.equal(r.decision, "outlier");
  assert.equal(r.cls, "emergente");
});

test("canal sin monetizar con pocas vistas no entra", () => {
  const r = precheck({ id: "v", views: 50000, publishedAt: daysAgo(20), durationSec: 600 }, { subs: 300, publishedAt: monthsAgo(3) }, T, NOW);
  assert.equal(r.decision, "reject");
});

test("nuevo monetizado de 8 meses, outlier contra su canal", () => {
  const channel = { subs: 4000, publishedAt: monthsAgo(8) };
  const video = { id: "v1", views: 90000, publishedAt: daysAgo(12), durationSec: 700 };
  const r = run(video, channel, uploads(20, 8000));
  assert.equal(r.decision, "outlier");
  assert.equal(r.cls, "nuevo_monetizado");
});

test("nuevo monetizado con pocos videos usa el respaldo vistas/subs", () => {
  const channel = { subs: 2000, publishedAt: monthsAgo(4) };
  const video = { id: "v1", views: 20000, publishedAt: daysAgo(12), durationSec: 700 };
  const r = run(video, channel, uploads(4, 3000));
  assert.equal(r.decision, "outlier");
  assert.equal(r.basis, "subs");
});

test("canal de 13 meses con 4k subs se evalúa como consolidado", () => {
  const r = precheck({ id: "v", views: 90000, publishedAt: daysAgo(12), durationSec: 700 }, { subs: 4000, publishedAt: monthsAgo(13) }, T, NOW);
  assert.equal(r.cls, "consolidado");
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
  assert.equal(precheck(shortVid, ch, T, NOW, { contentType: "shorts" }).decision, "outlier");
});

test("utilidades de texto y duración", () => {
  assert.equal(titleToQuery("I Tried #Fitness 💪 | (Shocking)"), "I Tried Shocking");
  assert.ok(jaccard(tokens("Cómo invertir en ETFs en 2026"), tokens("como invertir en etfs facil")) >= 0.5);
  assert.equal(parseISODuration("PT1H2M3S"), 3723);
  assert.equal(parseISODuration("P1DT1S"), 86401);
});
