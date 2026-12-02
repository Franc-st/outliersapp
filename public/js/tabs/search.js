// Buscador manual: una página de búsqueda clasificada con la fórmula nueva.
import { api, loadCategories } from "../api.js";
import { CLASSES, busy, categorySelect, chipBar, clear, compact, empty, h, outlierCard, status, toast, x1 } from "../ui.js";
import { refreshQuota } from "../quota.js";
import { addToHistory } from "./history.js";

let root, results = [], filter = "all", last = null;

export function mount(el) {
  root = el;
}

export async function show(opts) {
  const cats = await loadCategories();
  if (!root.childElementCount) render(cats);
  if (opts?.query) {
    root.querySelector("#q").value = opts.query;
    root.querySelector("#qCat").value = opts.categoryId || "";
    if (opts.items) { last = { query: opts.query, categoryId: opts.categoryId, nextPageToken: null }; results = opts.items; filter = "all"; renderResults(); status(root.querySelector("#searchStatus"), `Resultados guardados del ${new Date(opts.at).toLocaleString("es")} (sin gastar cuota).`); }
    else runSearch(false);
  }
}

function render(cats) {
  const form = h("form", { class: "search-form", onsubmit: (e) => { e.preventDefault(); runSearch(false); } },
    h("div", { class: "search-bar" },
      h("input", { id: "q", type: "text", placeholder: "Tema o búsqueda (ej. “cómo ahorrar en pareja”)", autocomplete: "off", required: true }),
      categorySelect(cats, "", { id: "qCat" }),
      h("button", { id: "qBtn", type: "submit", text: "Buscar" })
    ),
    h("label", { class: "inline-check" }, h("input", { id: "qSave", type: "checkbox" }), " Añadir esta query a la lista diaria del sector"),
    h("p", { class: "hint", text: "Cada búsqueda cuesta ~100 unidades + 1–3 por canal nuevo. Solo se muestran outliers reales (por encima de lo normal de su canal)." })
  );
  clear(root).append(
    form,
    h("div", { id: "searchChips" }),
    h("div", { id: "searchStatus", class: "status" }),
    h("div", { id: "searchResults", class: "results" }),
    h("div", { class: "more-wrap" }, h("button", { id: "moreBtn", class: "show-more hidden", type: "button", text: "Siguiente página (~100 u.)", onclick: (e) => busy(e.currentTarget, () => runSearch(true)) }))
  );
}

async function runSearch(more) {
  const q = root.querySelector("#q").value.trim();
  if (!q) return;
  const categoryId = root.querySelector("#qCat").value;
  const st = root.querySelector("#searchStatus");
  const btn = root.querySelector("#qBtn");
  if (!more) { results = []; filter = "all"; renderResults(); }
  status(st, "Buscando y calculando la línea base de cada canal…", "loading");
  btn.disabled = true;
  try {
    const res = await api("search", {
      method: "POST",
      body: { query: q, categoryId, pageToken: more ? last?.nextPageToken : null, save: root.querySelector("#qSave").checked }
    });
    last = { query: q, categoryId, nextPageToken: res.nextPageToken };
    const seen = new Set(results.map((r) => r.id));
    results.push(...res.outliers.filter((o) => !seen.has(o.id)));
    renderResults();
    const s = res.stats;
    const reasons = Object.entries(s.reasons || {}).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([r, n]) => `${r} (${n})`).join(", ");
    status(st, `${s.candidates} candidatos → ${s.outliers} outliers${s.pending ? ` · ${s.pending} pendientes de línea base (se resuelven en la cola)` : ""} · ${res.quotaCost} unidades${reasons ? ` · descartes: ${reasons}` : ""}`);
    if (!more) addToHistory({ query: q, categoryId, outliers: res.outliers, stats: s });
    if (root.querySelector("#qSave").checked) toast("Query añadida a la lista diaria.");
    refreshQuota();
  } catch (err) {
    status(st, err.message, "error");
  } finally {
    btn.disabled = false;
  }
}

function renderResults() {
  const counts = results.reduce((a, o) => { a[o.cls] = (a[o.cls] || 0) + 1; return a; }, {});
  const approved = results.filter((o) => o.approved).length;
  const opts = [{ value: "all", label: `Todos (${results.length})` },
    ...Object.keys(CLASSES).map((c) => ({ value: c, label: `${CLASSES[c].label} (${counts[c] || 0})` })),
    { value: "approved", label: `≈ aprobado (${approved})` }];
  clear(root.querySelector("#searchChips")).append(results.length ? chipBar(opts, filter, (v) => { filter = v; renderResults(); }) : "");
  const list = clear(root.querySelector("#searchResults"));
  const shown = results.filter((o) => filter === "all" || (filter === "approved" ? o.approved : o.cls === filter));
  if (results.length && !shown.length) list.append(empty("Ningún outlier en este filtro."));
  shown.forEach((o) => list.append(outlierCard(o, { onRelated: related })));
  root.querySelector("#moreBtn").classList.toggle("hidden", !last?.nextPageToken);
}

export async function related(o, box, btn) {
  await busy(btn, async () => {
    const res = await api("related", { method: "POST", body: { videoId: o.id, title: o.title, categoryId: o.categoryId } });
    btn.remove();
    box.append(
      h("div", { class: "related-title", text: `Mismo tema (“${res.query}”) · ${res.quotaCost} u.` }),
      res.outliers.length
        ? h("ul", { class: "related-list" }, res.outliers.map((r) => h("li", {},
          h("span", { class: "r-ratio", text: x1(r.score) }),
          h("a", { href: `https://www.youtube.com/watch?v=${encodeURIComponent(r.id)}`, target: "_blank", rel: "noopener", text: r.title }),
          h("span", { class: "muted small", text: ` · ${CLASSES[r.cls]?.label || r.cls} · ${compact(r.views)} vistas` }))))
        : h("p", { class: "related-empty", text: "Sin otros outliers para este tema." })
    );
    refreshQuota();
  });
}

