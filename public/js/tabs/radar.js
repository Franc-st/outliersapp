// Radar: canales que ya dieron outliers y se revisan a diario por ~3 unidades cada uno.
import { api, categoryName, loadCategories } from "../api.js";
import { CLASSES, ago, busy, categorySelect, clear, clsBadge, compact, empty, field, h, status, toast } from "../ui.js";
import { refreshQuota } from "../quota.js";

let root;

export function mount(el) {
  root = el;
}

export async function show() {
  const cats = await loadCategories();
  if (!root.childElementCount) render(cats);
  await load();
}

// Filtros por etiqueta (clase y "en racha") y orden por columna: se aplican en el navegador.
const view = { cls: "", hot: false, sort: { key: "", dir: -1 } };
let rows = [];

const AGE_TEXT = (m) => (m == null ? "—" : m < 24 ? `${Math.round(m)} m` : `${Math.round(m / 12)} a`);
const growth = (g) => (g == null ? "—" : `${g >= 0 ? "+" : ""}${compact(g)}`);

// [título, clave de orden, dirección inicial (1 = ascendente)]
const COLUMNS = [
  ["Canal", "title", 1], ["Clase", "cls", 1], ["Sector", "sector", 1], ["Subs", "subs", -1],
  ["+7 d", "growth7d", -1], ["+30 d", "growth30d", -1], ["Edad", "ageMonths", 1],
  ["Outliers", "outliers", -1], ["Revisado", "lastChecked", -1], ["", "", 0]
];

function render(cats) {
  const cat = categorySelect(cats);
  const onlyActive = h("input", { type: "checkbox", checked: true });
  const input = h("input", { type: "text", placeholder: "@handle, URL o ID (UC…) del canal" });
  const addCat = categorySelect(cats, "", { all: "Sin sector" });
  [cat, onlyActive].forEach((c) => c.addEventListener("change", load));
  root._filters = { cat, onlyActive };
  clear(root).append(
    h("div", { class: "panel-head" },
      h("div", {}, h("h2", { text: "Radar de canales" }),
        h("p", { class: "muted", text: "Todo canal que produce un outlier entra aquí. Cada día se revisan sus subidas nuevas: es la fuente más barata de outliers. \"En racha\" marca los canales que ganan suscriptores muy rápido aunque no tengan outliers: canales constantes que vale la pena estudiar. Toca una etiqueta para filtrar y el título de una columna para ordenar." }))),
    h("div", { class: "box row" }, input, addCat,
      h("button", { type: "button", text: "Vigilar canal", onclick: (e) => busy(e.currentTarget, async () => {
        const res = await api("channels", { method: "POST", body: { channel: input.value, categoryId: addCat.value } });
        toast(`Vigilando ${res.channel.title} (${compact(res.channel.subs)} subs).`);
        input.value = "";
        refreshQuota();
        await load();
      }) })),
    h("div", { class: "filters" }, field("Sector", cat), h("label", { class: "inline-check" }, onlyActive, " Solo activos")),
    h("div", { id: "rdChips", class: "chips" }),
    h("div", { id: "rdStatus", class: "status" }),
    h("div", { id: "rdList", class: "table-wrap wide" })
  );
}

async function load() {
  const { cat, onlyActive } = root._filters;
  const st = root.querySelector("#rdStatus");
  status(st, "Cargando…", "loading");
  try {
    const params = { active: onlyActive.checked ? "1" : "" };
    if (cat.value) params.category = cat.value;
    const res = await api("channels", { params });
    rows = res.channels.map((c) => ({ ...c, sector: c.categoryId ? categoryName(c.categoryId) : "" }));
    draw();
  } catch (err) {
    status(st, err.message, "error");
  }
}

function setCls(cls) { view.cls = view.cls === cls ? "" : cls; draw(); }
function setHot() { view.hot = !view.hot; draw(); }
function setSector(id) {
  const { cat } = root._filters;
  cat.value = cat.value === String(id ?? "") ? "" : String(id ?? "");
  load();
}

function drawChips() {
  const count = (fn) => rows.filter(fn).length;
  const chip = (label, n, active, onclick, cls) =>
    h("button", { type: "button", class: `chip ${active ? "active" : ""} ${cls || ""}`, onclick, "aria-pressed": String(active) }, label, h("span", { class: "chip-n", text: ` ${n}` }));
  clear(root.querySelector("#rdChips")).append(
    chip("Todas", rows.length, !view.cls && !view.hot, () => { view.cls = ""; view.hot = false; draw(); }),
    ...Object.entries(CLASSES).map(([v, c]) => chip(c.label, count((r) => r.cls === v), view.cls === v, () => setCls(v), `chip-${v}`)),
    chip("En racha", count((r) => r.hot), view.hot, setHot, "chip-hot")
  );
}

function sorted(list) {
  const { key, dir } = view.sort;
  if (!key) return list; // orden del servidor: en racha primero, luego por último outlier
  const val = (r) => (key === "cls" ? CLASSES[r.cls]?.label || r.cls : r[key]);
  return [...list].sort((a, b) => {
    const x = val(a), y = val(b);
    if (x == null || x === "") return 1; // vacíos siempre al final
    if (y == null || y === "") return -1;
    return (typeof x === "number" ? x - y : String(x).localeCompare(String(y), "es")) * dir;
  });
}

function draw() {
  drawChips();
  const st = root.querySelector("#rdStatus");
  const box = clear(root.querySelector("#rdList"));
  const list = sorted(rows.filter((r) => (!view.cls || r.cls === view.cls) && (!view.hot || r.hot)));
  const hotCount = rows.filter((r) => r.hot).length;
  status(st, rows.length ? `${list.length} de ${rows.length} canales · ${hotCount} en racha` : "");
  if (!list.length) {
    box.append(empty(view.hot ? "Ningún canal en racha todavía: el crecimiento se mide tras 7 días en el radar."
      : rows.length ? "Ningún canal con esta etiqueta." : "El radar se llena solo con cada outlier encontrado. También puedes añadir canales a mano."));
    return;
  }
  const sortBy = (key, firstDir) => {
    view.sort = view.sort.key === key ? { key, dir: -view.sort.dir } : { key, dir: firstDir };
    draw();
  };
  const head = COLUMNS.map(([t, key, firstDir]) => {
    if (!key) return h("th", { text: t });
    const on = view.sort.key === key;
    return h("th", { class: `sortable ${on ? "sorted" : ""}`, "aria-sort": on ? (view.sort.dir > 0 ? "ascending" : "descending") : "none" },
      h("button", { type: "button", class: "th-btn", title: "Ordenar", onclick: () => sortBy(key, firstDir) },
        t, h("span", { class: "sort-arrow", text: on ? (view.sort.dir > 0 ? " ▲" : " ▼") : "" })));
  });
  const tagBtn = (el, onclick, title) => {
    if (!el) return "—";
    el.classList.add("tag-filter");
    el.setAttribute("role", "button");
    el.tabIndex = 0;
    el.title = title;
    el.addEventListener("click", onclick);
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onclick(); } });
    return el;
  };
  box.append(h("table", { class: "queue-table" },
    h("thead", {}, h("tr", {}, head)),
    h("tbody", {}, list.map((c) => h("tr", { class: c.active ? "" : "muted" },
      h("td", {}, h("a", { href: `https://www.youtube.com/channel/${encodeURIComponent(c.id)}`, target: "_blank", rel: "noopener", text: c.title || c.id }),
        c.hot ? tagBtn(h("span", { class: "cls cls-hot", text: "En racha" }), setHot, view.hot ? "Quitar filtro" : "Ver solo los canales en racha") : null),
      h("td", {}, tagBtn(clsBadge(c.cls), () => setCls(c.cls), view.cls === c.cls ? "Quitar filtro" : `Ver solo ${CLASSES[c.cls]?.label || c.cls}`)),
      h("td", { class: "small" }, c.sector
        ? tagBtn(h("span", { class: "tag", text: c.sector }), () => setSector(c.categoryId), root._filters.cat.value ? "Quitar filtro" : `Ver solo ${c.sector}`)
        : "—"),
      h("td", { text: compact(c.subs) }),
      h("td", { class: c.growth7d > 0 ? "accent" : "", text: growth(c.growth7d) }),
      h("td", { class: c.growth30d > 0 ? "accent" : "", text: growth(c.growth30d) }),
      h("td", { class: "small", text: AGE_TEXT(c.ageMonths) }),
      h("td", { text: String(c.outliers) }),
      h("td", { class: "small", text: c.lastChecked ? ago(c.lastChecked) : "nunca" }),
      h("td", { class: "q-actions" },
        h("button", { type: "button", class: "ghost", text: c.active ? "Pausar" : "Activar",
          onclick: (e) => busy(e.currentTarget, async () => { await api("channels", { method: "PATCH", body: { channelId: c.id, active: !c.active } }); await load(); }) }),
        h("button", { type: "button", class: "ghost danger", text: "✕", title: "Dejar de vigilar",
          onclick: (e) => busy(e.currentTarget, async () => { await api("channels", { method: "DELETE", params: { channelId: c.id } }); await load(); }) }))
    )))
  ));
}
