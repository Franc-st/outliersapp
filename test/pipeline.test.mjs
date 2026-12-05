/**
 * Prueba de punta a punta del motor con D1 local (miniflare) y YouTube/Claude simulados:
 * planificador → búsqueda → clasificación → radar → ideas → decisiones.
 * Ejecutar: node --test test/pipeline.test.mjs
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { Budget, Db, encryptSecret, nowIso } from "../lib/core.js";
import { tick } from "../lib/jobs.js";
import { decideIdea, generateIdeas } from "../lib/ideas.js";
import { parseWorkspace } from "../lib/workspace.js";

const DAY = 86400000;
const iso = (daysAgo) => new Date(Date.now() - daysAgo * DAY).toISOString();
let proxy, env, dir;
const calls = [];

// --- YouTube simulado -------------------------------------------------------
const CHANNELS = {
  UC_big: { subs: 100000, published: iso(3000), base: 20000 },     // grande con un outlier real
  UC_search: { subs: 5000, published: iso(2500), base: 60000 },    // canal "de búsqueda": todo rinde 12× subs
  UC_emerg: { subs: 300, published: iso(150), base: 2000 },        // emergente
  UC_new: { subs: 3000, published: iso(240), base: 4000 },         // pequeño con etiqueta nuevo (empezó a publicar hace ~5 meses)
  UC_low: { subs: 20000, published: iso(2000), base: 1500 },       // pequeño con línea base por debajo de 2.000 → se descarta
  UC_page: { subs: 25000, published: iso(100), custom: true }       // 120 videos: el primero hace ~250 días (hay que pasar páginas)
};
const VIDEOS = {};
function addVideo(id, ch, views, daysAgo, dur = "PT10M") {
  VIDEOS[id] = { id, ch, views, published: iso(daysAgo), dur };
}
for (const [ch, c] of Object.entries(CHANNELS)) {
  if (c.custom) continue;
  for (let i = 0; i < 30; i++) addVideo(`${ch}_b${i}`, ch, Math.round(c.base * (0.7 + ((i * 37) % 60) / 100)), 10 + i * 5);
}
addVideo("vid_big_outlier", "UC_big", 400000, 20);
addVideo("vid_search_normal", "UC_search", 70000, 20);
addVideo("vid_emergent", "UC_emerg", 250000, 30);
addVideo("vid_new_outlier", "UC_new", 60000, 15);
addVideo("vid_too_recent", "UC_big", 900000, 2);
addVideo("vid_low", "UC_low", 60000, 20);
for (let i = 0; i < 120; i++) addVideo(`UC_page_b${i}`, "UC_page", 10000 + (i % 7) * 500, 10 + i * 2);
addVideo("vid_page", "UC_page", 200000, 20);

const videoItem = (v) => ({
  id: v.id,
  snippet: { channelId: v.ch, title: `Título ${v.id} cómo ahorrar dinero`, publishedAt: v.published, categoryId: "27", defaultAudioLanguage: "es", thumbnails: {} },
  statistics: { viewCount: String(v.views), likeCount: "10", commentCount: "1" },
  contentDetails: { duration: v.dur }
});

function youtube(url) {
  const ep = url.pathname.split("/").pop();
  const p = url.searchParams;
  calls.push(ep);
  if (ep === "search") {
    return { items: ["vid_big_outlier", "vid_search_normal", "vid_emergent", "vid_new_outlier", "vid_too_recent"].map((id) => ({ id: { videoId: id } })) };
  }
  if (ep === "videos" && p.get("chart") === "mostPopular") return { items: [] };
  if (ep === "videos") return { items: p.get("id").split(",").map((id) => VIDEOS[id]).filter(Boolean).map(videoItem) };
  if (ep === "channels") {
    return {
      items: p.get("id").split(",").filter((id) => CHANNELS[id]).map((id) => ({
        id, snippet: { title: id, publishedAt: CHANNELS[id].published, thumbnails: {} },
        statistics: { subscriberCount: String(CHANNELS[id].subs), videoCount: "31", viewCount: "1000000" },
        contentDetails: { relatedPlaylists: { uploads: `UU${id}` } }
      }))
    };
  }
  if (ep === "playlistItems") {
    const ch = p.get("playlistId").slice(2);
    const all = Object.values(VIDEOS).filter((v) => v.ch === ch).sort((a, b) => b.published.localeCompare(a.published));
    const from = Number(p.get("pageToken") || 0);
    return {
      items: all.slice(from, from + 50).map((v) => ({ contentDetails: { videoId: v.id, videoPublishedAt: v.published } })),
      nextPageToken: from + 50 < all.length ? String(from + 50) : undefined
    };
  }
  return { items: [] };
}

function claude(body) {
  calls.push("claude");
  const ids = [...body.messages[0].content.matchAll(/"id":"([\w]+)"/g)].map((m) => m[1]);
  const text = JSON.stringify({
    ideas: [{
      title: "Cómo ahorrar sin sufrir", angle: "ahorro automático", pattern: "Cómo X sin Y", why_it_works: "test",
      category_id: "27", source_video_ids: ids.slice(0, 2), adaptations: ["a", "b"]
    }, {
      title: "Idea inventada", angle: "x", pattern: "x", why_it_works: "x", category_id: "27", source_video_ids: ["no_existe"], adaptations: []
    }]
  });
  return { id: "msg_1", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 1, output_tokens: 1 } };
}

const realFetch = globalThis.fetch;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "outliers-d1-"));
  proxy = await getPlatformProxy({ configPath: "wrangler.toml", persist: { path: dir } });
  env = { DB: proxy.env.DB, ENC_KEY: "clave-de-prueba", AUTH_SECRET: "secreto-de-prueba" }; // pragma: allow-secret
  for (const file of readdirSync("migrations").filter((f) => f.endsWith(".sql")).sort()) {
    const sql = readFileSync(join("migrations", file), "utf8").replace(/--[^\n]*/g, "");
    for (const stmt of sql.split(";").map((s) => s.trim()).filter(Boolean)) await env.DB.prepare(stmt).run();
  }

  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.hostname === "www.googleapis.com") return Response.json(youtube(url));
    if (url.hostname === "api.anthropic.com") {
      const body = JSON.parse(init?.body ?? (await input.text()));
      return Response.json(claude(body));
    }
    return realFetch(input, init);
  };

  const now = nowIso();
  const settings = JSON.stringify({ niche: "finanzas", categories: ["27"], ideas: { model: "claude-haiku-5-5", perDay: 5 }, daily: { hour: 0 } });
  await env.DB.batch([
    env.DB.prepare("INSERT INTO users (id, email, name, salt, password_hash, claude_key_enc, claude_key_last4, created_at) VALUES ('u1', 'a@b.test', 'A', 's', 'h', ?, 'xxxx', ?)")
      .bind(await encryptSecret(env, "sk-ant-prueba"), now),
    env.DB.prepare("INSERT INTO workspaces (id, user_id, name, settings, created_at) VALUES ('w1', 'u1', 'Cliente', ?, ?)").bind(settings, now),
    env.DB.prepare("INSERT INTO yt_keys (id, workspace_id, label, key_enc, last4, daily_quota, enabled, created_at) VALUES ('k1', 'w1', 'K', ?, '1234', 10000, 1, ?)")
      .bind(await encryptSecret(env, "AIza-prueba"), now),
    env.DB.prepare("INSERT INTO queries (id, workspace_id, query, normalized, category_id, source, created_at) VALUES ('q1', 'w1', 'ahorrar dinero', 'ahorrar dinero', '27', 'manual', ?)").bind(now)
  ]);
});

after(async () => {
  globalThis.fetch = realFetch;
  await proxy?.dispose();
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows puede tener el archivo abierto */ }
});

const all = async (sql, ...p) => (await env.DB.prepare(sql).bind(...p).all()).results;

test("planifica el día, busca y clasifica por tamaño con etiquetas", async () => {
  const log = await tick(env, { workspaceId: "w1" });
  assert.equal(log.errors.length, 0, JSON.stringify(log.errors));
  assert.equal(log.planned.length, 1);
  assert.equal(log.planned[0].searches, 1);
  assert.ok(log.subrequests <= 45, `subpeticiones: ${log.subrequests}`);

  const out = await all("SELECT video_id, cls, tags, basis FROM outliers WHERE workspace_id = 'w1' ORDER BY video_id");
  const byId = Object.fromEntries(out.map((o) => [o.video_id, o]));
  assert.equal(byId.vid_big_outlier?.cls, "grande");
  assert.equal(byId.vid_big_outlier?.tags, "");
  assert.equal(byId.vid_big_outlier?.basis, "canal");
  assert.equal(byId.vid_emergent?.cls, "emergente");
  assert.equal(byId.vid_new_outlier?.cls, "pequeno");
  assert.equal(byId.vid_new_outlier?.tags, ",nuevo,");
  assert.equal(byId.vid_search_normal, undefined, "canal de búsqueda no es outlier");
  assert.equal(byId.vid_too_recent, undefined, "video de 2 días se descarta");

  const q = (await all("SELECT runs, hits FROM queries WHERE id = 'q1'"))[0];
  assert.deepEqual([q.runs, q.hits], [1, 3]);
  assert.equal((await all("SELECT COUNT(*) AS n FROM query_runs"))[0].n, 1);
  assert.equal((await all("SELECT COUNT(*) AS n FROM watched_channels WHERE workspace_id = 'w1'"))[0].n, 3);
  const usage = (await all("SELECT units FROM key_usage WHERE key_id = 'k1'"))[0];
  assert.ok(usage.units >= 100, `unidades registradas: ${usage.units}`);
  // No vuelve a planificar el mismo día
  const again = await tick(env, { workspaceId: "w1" });
  assert.equal(again.planned.length, 0);
});

test("ideas con Claude: solo ideas respaldadas, bola de nieve y decisiones", async () => {
  const ws = parseWorkspace((await all("SELECT * FROM workspaces WHERE id = 'w1'"))[0]);
  const ctx = { env, budget: new Budget(45) };
  ctx.db = new Db(env.DB, ctx.budget);
  const res = await generateIdeas(ctx, ws);
  assert.equal(res.created, 1, "la idea sin videos fuente válidos se descarta");
  const ideas = await all("SELECT * FROM ideas WHERE workspace_id = 'w1'");
  assert.equal(ideas.length, 1);
  assert.equal(JSON.parse(ideas[0].source_videos).length, 2);
  assert.equal((await all("SELECT COUNT(*) AS n FROM outliers WHERE idea_id IS NULL"))[0].n, 0);
  assert.ok((await all("SELECT COUNT(*) AS n FROM queries WHERE source = 'snowball'"))[0].n >= 1);

  await decideIdea(ctx, ws, ideas[0].id, "medium");
  let row = (await all("SELECT status, revisit_at FROM ideas WHERE id = ?", ideas[0].id))[0];
  assert.equal(row.status, "medium");
  assert.ok(row.revisit_at > nowIso().slice(0, 10), "vuelve en semanas, no hoy");

  await decideIdea(ctx, ws, ideas[0].id, "never", "ahorro automático");
  assert.equal((await all("SELECT COUNT(*) AS n FROM blocked_topics"))[0].n, 1);
  await decideIdea(ctx, ws, ideas[0].id, "reset");
  assert.equal((await all("SELECT COUNT(*) AS n FROM blocked_topics"))[0].n, 0);
  await decideIdea(ctx, ws, ideas[0].id, "approve");
  row = (await all("SELECT status FROM ideas WHERE id = ?", ideas[0].id))[0];
  assert.equal(row.status, "approved");
  assert.equal((await all("SELECT COUNT(*) AS n FROM approved_titles WHERE source = 'idea'"))[0].n, 1);
});

test("el radar revisa canales vigilados y registra snapshots", async () => {
  await env.DB.prepare("UPDATE watched_channels SET last_checked = NULL").run();
  await env.DB.prepare(`INSERT INTO jobs (workspace_id, type, payload, run_after, created_at, updated_at)
    VALUES ('w1', 'radar', ?, ?, ?, ?)`).bind(JSON.stringify({ channelIds: ["UC_big", "UC_emerg", "UC_new"] }), iso(1), nowIso(), nowIso()).run();
  const log = await tick(env, { workspaceId: "w1" });
  assert.equal(log.errors.length, 0, JSON.stringify(log.errors));
  const radar = log.jobs.find((j) => j.type === "radar");
  assert.ok(radar, "se ejecutó el job de radar");
  const checked = await all("SELECT COUNT(*) AS n FROM watched_channels WHERE last_checked IS NOT NULL");
  assert.equal(checked[0].n, 3);
  assert.ok(log.subrequests <= 45);
});

test("reclasifica lo guardado: re-etiqueta, descarta lo que no llega a la línea base y oculta ideas sin respaldo", async () => {
  const now = nowIso();
  const add = (id, ch, views, cls) => [
    env.DB.prepare(`INSERT OR IGNORE INTO videos (id, channel_id, title, thumb, published_at, duration_sec, category_id, views, likes, comments, updated_at)
      VALUES (?, ?, ?, '', ?, 600, '27', ?, 0, 0, ?)`).bind(id, ch, `Título ${id}`, VIDEOS[id].published, views, now),
    env.DB.prepare(`INSERT OR REPLACE INTO outliers (workspace_id, video_id, cls, score, z, basis, views_per_sub, mega, via, query, category_id, day, first_seen)
      VALUES ('w1', ?, ?, 5, 3, 'canal', 3, 0, 'search', '', '27', ?, ?)`).bind(id, cls, now.slice(0, 10), now)
  ];
  await env.DB.batch([
    ...add("vid_low", "UC_low", 60000, "consolidado"),
    ...add("vid_page", "UC_page", 200000, "consolidado"),
    env.DB.prepare("UPDATE outliers SET needs_reclass = 1, cls = 'consolidado'"),
    env.DB.prepare(`INSERT INTO ideas (id, workspace_id, day, title, source_videos, classes, status, created_at)
      VALUES ('i_low', 'w1', ?, 'Idea sin respaldo', '["vid_low"]', '["consolidado"]', 'new', ?)`).bind(now.slice(0, 10), now),
    env.DB.prepare(`INSERT INTO jobs (workspace_id, type, payload, run_after, created_at, updated_at) VALUES ('w1', 'reclassify', '{}', ?, ?, ?)`).bind(iso(1), now, now)
  ]);
  for (let i = 0; i < 6; i++) {
    const log = await tick(env, { workspaceId: "w1" });
    assert.equal(log.errors.length, 0, JSON.stringify(log.errors));
    const left = await all("SELECT COUNT(*) AS n FROM jobs WHERE type = 'reclassify' AND status = 'queued'");
    if (!left[0].n) break;
  }
  const out = Object.fromEntries((await all("SELECT video_id, cls, tags, discarded, discard_reason FROM outliers WHERE workspace_id = 'w1'")).map((o) => [o.video_id, o]));
  assert.equal(out.vid_low.discarded, 1, "línea base de 1.500 < 2.000 (piso de pequeño)");
  assert.match(out.vid_low.discard_reason, /línea base baja/);
  assert.equal(out.vid_big_outlier.cls, "grande");
  assert.equal(out.vid_emergent.cls, "emergente");
  assert.equal(out.vid_new_outlier.cls, "pequeno");
  assert.equal(out.vid_new_outlier.tags, ",nuevo,");
  assert.equal(out.vid_page.cls, "mediano");
  assert.equal(out.vid_page.tags, "", "su primer video tiene ~250 días aunque el canal se creó hace 100: no es nuevo");
  assert.equal(out.vid_page.discarded, 0);
  const ch = (await all("SELECT first_upload_at FROM channels WHERE id = 'UC_page'"))[0];
  assert.ok(ch.first_upload_at < iso(200), `primer video: ${ch.first_upload_at}`);
  assert.equal((await all("SELECT status FROM ideas WHERE id = 'i_low'"))[0].status, "discarded");
  assert.equal((await all("SELECT COUNT(*) AS n FROM outliers WHERE needs_reclass = 1"))[0].n, 0);
});
