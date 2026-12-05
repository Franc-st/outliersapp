// Configuración del cliente: keys, Claude, prompts, títulos aprobados, sectores, umbrales y corrida diaria.
import { api, notify, patchSettings, refreshMe, setWorkspace, state, ws } from "../api.js";
import { ago, busy, categorySelect, clear, compact, empty, field, h, parseCsv, toast } from "../ui.js";
import { refreshQuota } from "../quota.js";

let root;

export function mount(el) {
  root = el;
}

export async function show() {
  clear(root).append(h("p", { class: "status loading" }, h("span", { class: "spinner" }), "Cargando…"));
  let cats = [];
  try { cats = (await api("categories")).categories; state.categories = cats; } catch { /* sin keys aún */ }
  const w = ws();
  const s = w.settings;
  const d = state.me.defaults;
  clear(root).append(
    h("div", { class: "settings" },
      sectionClient(w),
      sectionKeys(),
      sectionProfile(s),
      sectionSectors(s, cats),
      sectionClaude(s, d),
      sectionPrompts(s, d),
      sectionApproved(cats),
      sectionThresholds(s, d),
      sectionDaily(s)
    )
  );
}

const box = (title, desc, ...children) => h("section", { class: "box" }, h("h3", { text: title }), desc ? h("p", { class: "hint", text: desc }) : null, ...children);
const num = (value, attrs = {}) => h("input", { type: "number", value: String(value ?? ""), ...attrs });

async function save(btn, settings, msg = "Guardado.") {
  await busy(btn, async () => { await patchSettings(settings); toast(msg); });
}

// --- Cliente ---------------------------------------------------------------
function sectionClient(w) {
  const name = h("input", { type: "text", value: w.name });
  const newName = h("input", { type: "text", placeholder: "Nombre del nuevo cliente" });
  return box("Cliente", "Cada cliente tiene sus propias keys de YouTube, sectores, queries, radar, ideas y títulos aprobados.",
    h("div", { class: "row" }, name,
      h("button", { type: "button", text: "Renombrar", onclick: (e) => busy(e.currentTarget, async () => { await patchSettings({}, name.value); notify("workspaces"); toast("Nombre actualizado."); }) }),
      h("button", { type: "button", class: "ghost danger", text: "Borrar cliente", onclick: (e) => busy(e.currentTarget, async () => {
        if (!window.confirm(`¿Borrar “${w.name}” y todos sus datos (keys, queries, ideas, títulos)? No se puede deshacer.`)) return;
        await api(`workspaces/${w.id}`, { method: "DELETE" });
        await refreshMe(); notify("workspaces"); setWorkspace(state.me.workspaces[0].id); toast("Cliente borrado.");
      }) })),
    h("div", { class: "row" }, newName,
      h("button", { type: "button", class: "ghost", text: "Crear cliente (copia estos ajustes)", onclick: (e) => busy(e.currentTarget, async () => {
        const res = await api("workspaces", { method: "POST", body: { name: newName.value, copyFrom: w.id } });
        await refreshMe(); notify("workspaces"); setWorkspace(res.workspace.id); toast(`Cliente “${res.workspace.name}” creado. Añádele sus keys.`);
      }) }))
  );
}

// --- Keys de YouTube ---------------------------------------------------------
function sectionKeys() {
  const list = h("div", { class: "keys" });
  const label = h("input", { type: "text", placeholder: "Etiqueta (ej. cuenta de Ana)" });
  const key = h("input", { type: "password", placeholder: "API key de YouTube Data v3", autocomplete: "off" });
  const quota = num(10000, { min: 100, step: 100, class: "narrow", title: "Cuota diaria de la key" });
  const load = async () => {
    const res = await api("keys");
    clear(list);
    if (!res.keys.length) { list.append(empty("Sin keys. La búsqueda diaria necesita al menos una.")); return; }
    list.append(h("p", { class: "hint", text: `Hoy (día del Pacífico ${res.day}): ${compact(res.totals.used)} de ${compact(res.totals.quota)} unidades.` }));
    for (const k of res.keys) {
      const pct = Math.min(100, Math.round((k.used / k.dailyQuota) * 100));
      list.append(h("div", { class: `key-row${k.enabled ? "" : " muted"}` },
        h("div", { class: "key-main" },
          h("b", { text: k.label }), h("code", { text: ` ${k.masked}` }),
          k.exhaustedToday ? h("span", { class: "tag gold", text: "agotada hoy" }) : null,
          k.lastError ? h("span", { class: "tag bad", title: k.lastError, text: "error" }) : null,
          h("div", { class: "bar" }, h("span", { style: `width:${pct}%` })),
          h("small", { class: "muted", text: `${compact(k.used)} / ${compact(k.dailyQuota)} · añadida ${ago(k.createdAt)}` })),
        h("div", { class: "q-actions" },
          h("button", { type: "button", class: "ghost small", text: k.enabled ? "Desactivar" : "Activar",
            onclick: (e) => busy(e.currentTarget, async () => { await api("keys", { method: "PATCH", body: { id: k.id, enabled: !k.enabled } }); await load(); refreshQuota(); }) }),
          h("button", { type: "button", class: "ghost small danger", text: "Quitar",
            onclick: (e) => busy(e.currentTarget, async () => { if (!window.confirm(`¿Quitar la key ${k.label}?`)) return; await api("keys", { method: "DELETE", params: { id: k.id } }); await load(); refreshQuota(); }) }))
      ));
    }
  };
  load().catch((err) => list.append(empty(err.message)));
  return box("API keys de YouTube", "Pool de keys de las cuentas de este cliente. Se usa siempre la que tiene más cuota libre y, si una se agota, se pasa a la siguiente. Se guardan cifradas; aquí solo ves los últimos 4 caracteres.",
    list,
    h("div", { class: "row" }, label, key, quota,
      h("button", { type: "button", text: "Añadir key", onclick: (e) => busy(e.currentTarget, async () => {
        await api("keys", { method: "POST", body: { key: key.value.trim(), label: label.value, dailyQuota: quota.value } });
        key.value = ""; label.value = "";
        toast("Key validada y guardada.");
        state.categories = [];
        await load(); refreshQuota();
      }) }))
  );
}

// --- Perfil -----------------------------------------------------------------
function sectionProfile(s) {
  const niche = h("textarea", { rows: 2, placeholder: "Ej. Finanzas personales para parejas jóvenes en México; tono cercano; sin cripto." });
  niche.value = s.niche;
  const lang = h("input", { type: "text", value: s.lang, class: "narrow", maxlength: 5 });
  const region = h("input", { type: "text", value: s.region, class: "narrow", maxlength: 2 });
  const langs = h("input", { type: "text", value: s.langs.join(", ") });
  const tz = h("input", { type: "text", value: s.timezone });
  const ct = h("select", {}, [["videos", "Solo videos largos"], ["shorts", "Solo shorts"], ["both", "Ambos (por separado)"]].map(([v, l]) => h("option", { value: v, text: l, selected: s.contentType === v })));
  return box("Perfil del cliente", "Claude usa el nicho para proponer ideas; la región e idioma orientan las búsquedas.",
    field("Nicho / cliente", niche),
    h("div", { class: "row" }, field("Idioma de búsqueda", lang), field("Región", region), field("Idiomas de audio aceptados", langs, "Separados por coma. Videos sin idioma declarado se aceptan."), field("Zona horaria", tz), field("Formato", ct)),
    h("button", { type: "button", text: "Guardar perfil", onclick: (e) => save(e.currentTarget, {
      niche: niche.value.trim(), lang: lang.value.trim().toLowerCase(), region: region.value.trim().toUpperCase(),
      langs: langs.value.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean), timezone: tz.value.trim(), contentType: ct.value
    }, "Perfil guardado. Si cambiaste región o idioma, recarga para ver sus sectores.") })
  );
}

// --- Sectores ---------------------------------------------------------------
function sectionSectors(s, cats) {
  if (!cats.length) return box("Sectores activos", "Añade una key de YouTube para cargar las categorías de la región.");
  const checks = cats.map((c) => h("label", {}, h("input", { type: "checkbox", value: c.id, checked: s.categories.includes(c.id) }), ` ${c.title}`));
  return box("Sectores activos", "Las búsquedas diarias y los populares se reparten entre estos sectores. Sin ninguno marcado se usan todos.",
    h("div", { class: "category-checks" }, checks),
    h("button", { type: "button", text: "Guardar sectores", onclick: (e) => save(e.currentTarget, {
      categories: checks.map((l) => l.querySelector("input")).filter((i) => i.checked).map((i) => i.value)
    }) })
  );
}

// --- Claude -----------------------------------------------------------------
function sectionClaude(s, d) {
  const key = h("input", { type: "password", placeholder: state.me.user.claudeKey || "sk-ant-…", autocomplete: "off" });
  const model = h("select", {}, d.models.map((m) => h("option", { value: m, selected: s.ideas.model === m, text: { "claude-opus-5-5": "Opus 5.5 (mejor calidad)", "claude-sonnet-5-5": "Sonnet 5.5 (equilibrado)", "claude-haiku-5-5": "Haiku 5.5 (más barato)" }[m] || m })));
  const perDay = num(s.ideas.perDay, { min: 1, max: 30, class: "narrow" });
  const weeks = num(s.ideas.revisitWeeks, { min: 1, max: 52, class: "narrow" });
  return box("Claude", "Tu key de Anthropic (es de tu cuenta, no del cliente). El coste de Claude va aparte de Cloudflare.",
    h("div", { class: "row" }, key,
      h("button", { type: "button", text: "Guardar key", onclick: (e) => busy(e.currentTarget, async () => {
        await api("user", { method: "POST", body: { claudeKey: key.value.trim() } });
        key.value = ""; await refreshMe(); key.placeholder = state.me.user.claudeKey || "sk-ant-…"; toast("Claude key guardada.");
      }) })),
    h("div", { class: "row" }, field("Modelo", model), field("Ideas por día", perDay), field("Mediano plazo: vuelve en (semanas)", weeks)),
    h("button", { type: "button", text: "Guardar", onclick: (e) => save(e.currentTarget, { ideas: { model: model.value, perDay: Number(perDay.value), revisitWeeks: Number(weeks.value) } }) })
  );
}

// --- Prompts ----------------------------------------------------------------
function sectionPrompts(s, d) {
  const mk = (value, def) => { const t = h("textarea", { rows: 12, class: "mono" }); t.value = value || def; return t; };
  const topical = mk(s.prompts.topical, d.topicalPrompt);
  const ideas = mk(s.prompts.ideas, d.ideasPrompt);
  const clean = (t, def) => (t.value.trim() === def.trim() ? "" : t.value);
  return box("Prompts", "Variables: topical map → {sector} {idioma} {nicho} {semilla} {ejemplos} {bloqueados} {n}. Ideas → {nicho} {idioma} {n} {aprobados} {bloqueados} {recientes} {outliers}.",
    h("details", {}, h("summary", { text: "Prompt de topical map" }), topical,
      h("button", { type: "button", class: "ghost small", text: "Restaurar por defecto", onclick: () => { topical.value = d.topicalPrompt; } })),
    h("details", {}, h("summary", { text: "Prompt de ideas diarias" }), ideas,
      h("button", { type: "button", class: "ghost small", text: "Restaurar por defecto", onclick: () => { ideas.value = d.ideasPrompt; } })),
    h("button", { type: "button", text: "Guardar prompts", onclick: (e) => save(e.currentTarget, { prompts: { topical: clean(topical, d.topicalPrompt), ideas: clean(ideas, d.ideasPrompt) } }) })
  );
}

// --- Títulos aprobados --------------------------------------------------------
function sectionApproved(cats) {
  const ta = h("textarea", { rows: 5, placeholder: "Un título por línea, o sube un CSV (columna “title”/“titulo” y opcional “sector”/“categoria”)" });
  const file = h("input", { type: "file", accept: ".csv,.txt,.tsv" });
  const cat = categorySelect(cats, "", { all: "Sin sector" });
  const asQueries = h("input", { type: "checkbox", checked: true });
  const listBox = h("div", {});
  const search = h("input", { type: "search", placeholder: "Buscar en tus títulos" });
  let items = null;

  file.addEventListener("change", async () => {
    const f = file.files[0];
    if (!f) return;
    const rows = parseCsv(await f.text());
    const head = rows[0].map((x) => x.trim().toLowerCase());
    let ti = head.findIndex((x) => ["title", "titulo", "título", "titles", "titulos"].includes(x));
    const ci = head.findIndex((x) => ["sector", "categoria", "categoría", "category", "category_id"].includes(x));
    const body = ti >= 0 ? rows.slice(1) : rows;
    if (ti < 0) ti = 0;
    const byName = new Map(cats.map((c) => [c.title.toLowerCase(), c.id]));
    items = body.map((r) => {
      const raw = ci >= 0 ? String(r[ci] || "").trim() : "";
      return { title: String(r[ti] || "").trim(), categoryId: cats.some((c) => c.id === raw) ? raw : byName.get(raw.toLowerCase()) || "" };
    }).filter((i) => i.title);
    ta.value = items.slice(0, 50).map((i) => i.title).join("\n") + (items.length > 50 ? `\n… y ${items.length - 50} más` : "");
    toast(`${items.length} títulos leídos del archivo.`);
  });
  ta.addEventListener("input", () => { items = null; });

  const load = async () => {
    const res = await api("approved", { params: { q: search.value.trim(), limit: 100 } });
    clear(listBox).append(
      h("p", { class: "hint", text: `${res.total} títulos aprobados${search.value ? " con ese texto" : ""}.` }),
      res.titles.length ? h("ul", { class: "compact-list" }, res.titles.map((t) => h("li", {},
        t.title, h("span", { class: "muted small", text: ` · ${t.source === "idea" ? "de una idea" : "importado"}` }),
        h("button", { type: "button", class: "ghost tiny danger", text: "✕", onclick: (e) => busy(e.currentTarget, async () => { await api("approved", { method: "DELETE", params: { id: t.id } }); await load(); }) })
      ))) : null,
      res.total ? h("button", { type: "button", class: "ghost small danger", text: "Borrar todos", onclick: (e) => busy(e.currentTarget, async () => {
        if (!window.confirm("¿Borrar todos los títulos aprobados de este cliente?")) return;
        await api("approved", { method: "DELETE", params: { all: "1" } }); await load();
      }) }) : null
    );
  };
  search.addEventListener("change", load);
  load().catch(() => {});

  return box("Títulos aprobados", "Tu base de títulos que ya funcionan. Se usan como ejemplos para Claude, como queries directas y para marcar outliers “≈ aprobado”.",
    ta, h("div", { class: "row" }, file, field("Sector por defecto", cat), h("label", { class: "inline-check" }, asQueries, " Añadir también como queries")),
    h("button", { type: "button", text: "Importar", onclick: (e) => busy(e.currentTarget, async () => {
      const list = items || ta.value.split(/\r?\n/).map((t) => ({ title: t.trim() })).filter((i) => i.title);
      const res = await api("approved", { method: "POST", body: { items: list.map((i) => ({ title: i.title, categoryId: i.categoryId || cat.value })), asQueries: asQueries.checked } });
      toast(`${res.added} títulos nuevos (${res.received - res.added} ya estaban).`);
      ta.value = ""; file.value = ""; items = null;
      await load();
    }) }),
    h("hr"), search, listBox
  );
}

// --- Umbrales ---------------------------------------------------------------
const THRESHOLDS = [
  ["monetization", "Umbral de monetización (subs)", "1.000 hoy; súbelo si YouTube cambia el requisito."],
  ["emergentMinViews", "Emergente: vistas mínimas del video", "Canales bajo el umbral de monetización con al menos estas vistas."],
  ["emergentMinBaseline", "Emergente: línea base mínima (vistas)", "Vistas típicas mínimas del canal emergente."],
  ["minBaselineSmall", "Pequeño: línea base mínima (vistas)", "Vistas típicas mínimas de un canal de 1.000 a 20.000 subs."],
  ["minBaseline", "Mediano: línea base mínima (vistas)", "Vistas típicas mínimas de un canal de 20.000 a 50.000 subs."],
  ["minBaselineLarge", "Grande: línea base mínima (vistas)", "Vistas típicas mínimas de un canal de más de 50.000 subs."],
  ["newMaxSubs", "Pequeño: subs máximos", "Por encima, el canal es mediano."],
  ["midMaxSubs", "Mediano: subs máximos", "Por encima, el canal es grande."],
  ["newMaxAgeMonths", "Etiqueta Nuevo: meses máximos desde su primer video", ""],
  ["minScore", "Outlier: ×mínimo sobre su mediana", ""],
  ["minZ", "Outlier: z robusto mínimo", "Constancia: cuántas desviaciones sobre lo normal del canal. No se exige desde el × de mega."],
  ["megaScore", "Mega: ×mínimo", "Desde este × el video entra aunque no pase la z."],
  ["consolidatedMinViewsPerSub", "Canales monetizados: vistas ÷ subs mínimo", "El video debe superar sus suscriptores × esto (1 = más vistas que subs)."],
  ["fallbackRatio", "Sin línea base: vistas ÷ subs mínimo", "Para canales con menos de 10 videos comparables."],
  ["hitsMinBaseline", "Éxitos sueltos: línea base mínima (vistas)", "Canales entre esta línea base y el piso de su clase pueden entrar con la etiqueta Éxitos sueltos."],
  ["minHits", "Éxitos sueltos: éxitos mínimos", "Contando el video encontrado."],
  ["hitMultiple", "Éxitos sueltos: × sobre su mediana", "Lo que cuenta como un éxito."],
  ["hitMinViews", "Éxitos sueltos: vistas mínimas de un éxito", "También es el mínimo para canales con menos de 10 videos."],
  ["hitScanVideos", "Éxitos sueltos: últimos N videos", ""],
  ["hitWindowDays", "Éxitos sueltos: últimos N días", ""],
  ["minAgeDays", "Edad mínima del video (días)", ""],
  ["maxAgeDays", "Edad máxima del video (días)", ""],
  ["hotPct7", "Radar en racha: % de subs en 7 días", ""],
  ["hotMin7", "Radar en racha: subs mínimos en 7 días", ""],
  ["hotPct30", "Radar en racha: % de subs en 30 días", ""],
  ["hotMin30", "Radar en racha: subs mínimos en 30 días", ""]
];

function sectionThresholds(s, d) {
  const inputs = THRESHOLDS.map(([k]) => [k, num(s.thresholds[k], { step: "any", min: 0 })]);
  return box("Clasificación de outliers", "Valores por defecto entre paréntesis.",
    h("div", { class: "filters" }, inputs.map(([k, inp], i) => field(`${THRESHOLDS[i][1]} (${compact(d.thresholds[k])})`, inp, THRESHOLDS[i][2]))),
    h("div", { class: "row" },
      h("button", { type: "button", text: "Guardar umbrales", onclick: (e) => save(e.currentTarget, { thresholds: Object.fromEntries(inputs.map(([k, inp]) => [k, Number(inp.value)])) }) }),
      h("button", { type: "button", class: "ghost", text: "Restaurar", onclick: () => inputs.forEach(([k, inp]) => { inp.value = d.thresholds[k]; }) }))
  );
}

// --- Corrida diaria -----------------------------------------------------------
function sectionDaily(s) {
  const enabled = h("input", { type: "checkbox", checked: s.daily.enabled });
  const hour = num(s.daily.hour, { min: 0, max: 23, class: "narrow" });
  const budget = num(s.daily.budgetUnits, { min: 0, step: 100 });
  const split = Object.fromEntries(["search", "radar", "popular"].map((k) => [k, num(s.daily.split[k], { min: 0, max: 100, class: "narrow" })]));
  return box("Corrida diaria", "Cada día, a la hora indicada, se planifican búsquedas, revisión del radar y populares; 30 min después Claude genera las ideas. Corre en Cloudflare (gratis).",
    h("label", { class: "inline-check" }, enabled, " Activada"),
    h("div", { class: "row" },
      field("Hora (zona del cliente)", hour),
      field("Presupuesto (unidades)", budget, "0 = 90 % de la cuota de las keys activas."),
      field("% búsquedas", split.search), field("% radar", split.radar), field("% populares", split.popular)),
    h("button", { type: "button", text: "Guardar corrida", onclick: (e) => save(e.currentTarget, {
      daily: { enabled: enabled.checked, hour: Number(hour.value), budgetUnits: Number(budget.value),
        split: { search: Number(split.search.value), radar: Number(split.radar.value), popular: Number(split.popular.value) } }
    }) })
  );
}
