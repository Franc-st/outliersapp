// Historial del buscador manual (se sincroniza con tu cuenta).
import { api, categoryName, loadCategories } from "../api.js";
import { ago, busy, clear, empty, h, status, toast } from "../ui.js";

const MAX_ENTRIES = 100;
const MAX_ITEMS = 20;
let root, showTab, groups = null, updatedAt = "";

export function mount(el, ctx) {
  root = el;
  showTab = ctx.showTab;
}

export async function show() {
  await loadCategories();
  clear(root).append(
    h("div", { class: "panel-head" },
      h("h2", { text: "Historial de búsquedas" }),
      h("button", { type: "button", class: "ghost danger small", text: "Borrar todo", onclick: (e) => busy(e.currentTarget, clearAll) })
    ),
    h("div", { id: "histStatus", class: "status" }),
    h("div", { id: "histList", class: "history-list" })
  );
  await load();
}

async function load() {
  try {
    const res = await api("history");
    groups = res.groups; updatedAt = res.updatedAt;
    render();
  } catch (err) {
    status(root.querySelector("#histStatus"), err.message, "error");
  }
}

function render() {
  const list = clear(root.querySelector("#histList"));
  if (!groups?.length) { list.append(empty("Aún no hay búsquedas.")); return; }
  for (const g of groups) {
    list.append(h("div", { class: "history-item" },
      h("div", { class: "history-main" },
        h("button", { type: "button", class: "history-query-btn", text: g.query, onclick: () => showTab("search", { query: g.query, categoryId: g.categoryId, items: g.items, at: g.at }) }),
        h("div", { class: "history-meta", text: `${categoryName(g.categoryId)} · ${g.count ?? g.items?.length ?? 0} outliers de ${g.candidates ?? "?"} candidatos · ${ago(g.at)}` })
      ),
      h("div", { class: "history-actions" },
        h("button", { type: "button", class: "ghost small", text: "Repetir", title: "Vuelve a buscar (gasta cuota)", onclick: () => showTab("search", { query: g.query, categoryId: g.categoryId }) }),
        h("button", { type: "button", class: "ghost small danger", text: "Quitar", onclick: (e) => busy(e.currentTarget, () => remove(g.id)) })
      )
    ));
  }
}

async function persist() {
  updatedAt = new Date().toISOString();
  await api("history", { method: "POST", body: { updatedAt, groups } });
}

async function remove(id) {
  groups = groups.filter((g) => g.id !== id);
  await persist();
  render();
}

async function clearAll() {
  if (!window.confirm("¿Borrar todo el historial de búsquedas?")) return;
  await api("history", { method: "DELETE" });
  groups = [];
  render();
  toast("Historial borrado.");
}

/** Lo llama el buscador tras cada búsqueda nueva. */
export async function addToHistory({ query, categoryId, outliers, stats }) {
  try {
    if (!groups) groups = (await api("history")).groups;
    const items = outliers.slice().sort((a, b) => b.score - a.score).slice(0, MAX_ITEMS).map((o) => ({
      id: o.id, title: o.title, thumb: o.thumb, publishedAt: o.publishedAt, durationSec: o.durationSec, views: o.views,
      channelTitle: o.channelTitle, subs: o.subs, channelAgeMonths: o.channelAgeMonths, cls: o.cls, score: o.score, z: o.z,
      basis: o.basis, viewsPerSub: o.viewsPerSub, mega: o.mega, categoryId: o.categoryId, approved: o.approved
    }));
    groups = [{ id: `h${Date.now()}`, query, categoryId, at: new Date().toISOString(), count: outliers.length, candidates: stats.candidates, items },
      ...groups.filter((g) => !(g.query === query && g.categoryId === categoryId))].slice(0, MAX_ENTRIES);
    await persist();
    if (root?.isConnected && root.childElementCount) render();
  } catch { /* el historial no debe romper la búsqueda */ }
}
