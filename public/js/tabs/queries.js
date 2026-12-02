// Queries por sector: la lista que alimenta la búsqueda diaria + registro de uso.
import { api, categoryName, loadCategories, ws } from "../api.js";
import { ago, busy, categorySelect, clear, empty, field, h, status, toast } from "../ui.js";

const SOURCE_LABEL = { manual: "manual", topical_map: "topical map", approved: "título aprobado", snowball: "bola de nieve" };
const STATUS_LABEL = { active: "activa", paused: "pausada", done: "agotada" };
let root, sectors = [], openCat = null;

export function mount(el) {
  root = el;
}

export async function show() {
  const cats = await loadCategories();
  if (!root.childElementCount) render(cats);
  await load();
}

function render(cats) {
  const addCat = categorySelect(cats, "", { all: "Sin sector" });
  const addText = h("textarea", { rows: 3, placeholder: "Una query por línea" });
  const tmCat = categorySelect(cats, "", { all: "General" });
  const tmSeed = h("input", { type: "text", placeholder: "Semilla opcional (subtema, producto, audiencia…)" });
  const tmN = h("input", { type: "number", min: 5, max: 100, value: 30, class: "narrow" });
  const tmOut = h("div", { class: "tm-out" });

  clear(root).append(
    h("div", { class: "panel-head" },
      h("div", {}, h("h2", { text: "Queries por sector" }),
        h("p", { class: "muted", text: "Cada día se ejecutan las mejores queries activas, repartidas entre sectores. Una query con 3 corridas sin outliers pasa a “agotada”." })),
      h("button", { type: "button", class: "ghost small", text: "Ver registro de uso", onclick: (e) => busy(e.currentTarget, showRuns) })
    ),
    h("div", { class: "grid-2" },
      h("div", { class: "box" },
        h("h3", { text: "Añadir queries" }),
        field("Sector", addCat), addText,
        h("button", { type: "button", text: "Añadir", onclick: (e) => busy(e.currentTarget, async () => {
          const items = addText.value.split(/\r?\n/).map((q) => q.trim()).filter(Boolean).map((query) => ({ query, categoryId: addCat.value }));
          if (!items.length) return;
          const res = await api("queries", { method: "POST", body: { items, source: "manual" } });
          toast(`${res.added} queries nuevas (${res.received - res.added} ya existían).`);
          addText.value = "";
          await load();
        }) })
      ),
      h("div", { class: "box" },
        h("h3", { text: "Topical map con Claude" }),
        h("div", { class: "row" }, field("Sector", tmCat), field("Cuántas", tmN)), tmSeed,
        h("div", { class: "row" },
          h("button", { type: "button", text: "Generar y añadir", onclick: (e) => busy(e.currentTarget, () => topical(false)) }),
          h("button", { type: "button", class: "ghost", text: "Ver prompt", onclick: (e) => busy(e.currentTarget, () => topical(true)) })
        ),
        tmOut
      )
    ),
    h("div", { id: "qStatus", class: "status" }),
    h("div", { id: "qSectors", class: "sectors" }),
    h("div", { id: "qRuns" })
  );

  async function topical(preview) {
    const body = { categoryId: tmCat.value, categoryTitle: tmCat.value ? categoryName(tmCat.value) : "general", seed: tmSeed.value, n: tmN.value, preview };
    const res = await api("queries/topical", { method: "POST", body });
    if (preview) { clear(tmOut).append(h("pre", { class: "prompt-preview", text: res.prompt })); return; }
    clear(tmOut).append(h("p", { class: "hint ok", text: `${res.added} queries nuevas de ${res.queries.length} generadas.` }),
      h("ul", { class: "compact-list" }, res.queries.map((q) => h("li", { text: `${q.query} — ${q.subtopic}` }))));
    openCat = tmCat.value;
    await load();
  }
}

async function load() {
  const st = root.querySelector("#qStatus");
  status(st, "Cargando…", "loading");
  try {
    sectors = (await api("queries")).sectors;
    status(st, "");
    renderSectors();
  } catch (err) {
    status(st, err.message, "error");
  }
}

function renderSectors() {
  const box = clear(root.querySelector("#qSectors"));
  if (!sectors.length) { box.append(empty("Aún no hay queries. Añádelas a mano, genera un topical map o importa títulos aprobados como queries.")); return; }
  const activeCats = ws()?.settings.categories || [];
  for (const s of sectors.sort((a, b) => b.active - a.active)) {
    const inactive = activeCats.length && s.categoryId && !activeCats.includes(s.categoryId);
    const det = h("details", { class: "sector", open: openCat === s.categoryId },
      h("summary", {},
        h("b", { text: categoryName(s.categoryId) }),
        h("span", { class: "muted small", text: ` · ${s.active || 0} activas · ${s.paused || 0} pausadas · ${s.done || 0} agotadas · ${s.runs} corridas · ${s.hits} outliers` }),
        inactive ? h("span", { class: "tag gold", text: "sector no activo en Configuración" }) : null
      ),
      h("div", { class: "row" },
        h("button", { type: "button", class: "ghost small", text: "Pausar sector", onclick: (e) => busy(e.currentTarget, () => sectorStatus(s.categoryId, "paused")) }),
        h("button", { type: "button", class: "ghost small", text: "Activar sector", onclick: (e) => busy(e.currentTarget, () => sectorStatus(s.categoryId, "active")) })
      ),
      h("div", { class: "table-wrap" }, h("table", { class: "queue-table" },
        h("thead", {}, h("tr", {}, ["Query", "Origen", "Estado", "Prioridad", "Corridas", "Outliers", "Última", ""].map((t) => h("th", { text: t })))),
        h("tbody", {}, s.queries.map((q) => h("tr", { class: q.status !== "active" ? "muted" : "" },
          h("td", { text: q.query }),
          h("td", { class: "small", text: SOURCE_LABEL[q.source] || q.source }),
          h("td", { class: "small", text: STATUS_LABEL[q.status] || q.status }),
          h("td", { class: "q-actions" },
            h("button", { type: "button", class: "ghost", text: "−", title: "Bajar prioridad", onclick: (e) => busy(e.currentTarget, () => patch({ id: q.id, priority: q.priority - 1 }, s)) }),
            ` ${q.priority} `,
            h("button", { type: "button", class: "ghost", text: "+", title: "Subir prioridad", onclick: (e) => busy(e.currentTarget, () => patch({ id: q.id, priority: q.priority + 1 }, s)) })),
          h("td", { text: String(q.runs) }),
          h("td", { text: String(q.hits) }),
          h("td", { class: "small", text: q.lastRunAt ? ago(q.lastRunAt) : "—" }),
          h("td", { class: "q-actions" },
            h("button", { type: "button", class: "ghost", text: q.status === "active" ? "Pausar" : "Activar",
              onclick: (e) => busy(e.currentTarget, () => patch({ id: q.id, status: q.status === "active" ? "paused" : "active" }, s)) }),
            h("button", { type: "button", class: "ghost danger", text: "✕", title: "Borrar",
              onclick: (e) => busy(e.currentTarget, async () => { await api("queries", { method: "DELETE", params: { id: q.id } }); openCat = s.categoryId; await load(); }) })
          )
        )))
      ))
    );
    box.append(det);
  }
}

async function patch(body, s) {
  await api("queries", { method: "PATCH", body });
  openCat = s.categoryId;
  await load();
}

async function sectorStatus(categoryId, st) {
  await api("queries", { method: "PATCH", body: { categoryId, status: st } });
  openCat = categoryId;
  await load();
}

async function showRuns() {
  const res = await api("queries", { params: { runs: "1", limit: 300 } });
  const box = clear(root.querySelector("#qRuns"));
  box.append(h("div", { class: "box" },
    h("h3", { text: "Registro de uso (últimas 300 ejecuciones)" }),
    res.runs.length ? h("div", { class: "table-wrap" }, h("table", { class: "queue-table" },
      h("thead", {}, h("tr", {}, ["Día", "Query", "Sector", "Origen", "Unidades", "Candidatos", "Outliers", "Pendientes"].map((t) => h("th", { text: t })))),
      h("tbody", {}, res.runs.map((r) => h("tr", {},
        h("td", { text: r.day }), h("td", { text: r.query }), h("td", { text: categoryName(r.category_id) }),
        h("td", { class: "small", text: r.query_id ? "diaria" : "buscador" }),
        h("td", { text: String(r.units) }), h("td", { text: String(r.candidates) }), h("td", { text: String(r.outliers) }), h("td", { text: String(r.pending) })
      )))
    )) : empty("Todavía no se ha ejecutado ninguna query.")
  ));
  box.scrollIntoView({ behavior: "smooth" });
}
