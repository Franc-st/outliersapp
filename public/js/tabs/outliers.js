// Outliers guardados + experimento "fórmula vieja vs nueva".
import { api, loadCategories } from "../api.js";
import { CLASSES, TAGS, busy, categorySelect, clear, clsBadge, compact, downloadCsv, empty, field, h, outlierCard, status, x1 } from "../ui.js";
import { related } from "./search.js";
import { refreshQuota } from "../quota.js";

const PAGE = 60;
let root, items = [], offset = 0;

export function mount(el) {
  root = el;
}

export async function show() {
  if (root.childElementCount) return;
  const cats = await loadCategories();
  const f = {
    days: h("select", {}, [[1, "Hoy"], [3, "3 días"], [7, "7 días"], [30, "30 días"], [90, "90 días"]].map(([v, l]) => h("option", { value: v, text: l, selected: v === 7 }))),
    cls: h("select", {}, h("option", { value: "", text: "Todas las clases" }), Object.entries(CLASSES).map(([v, c]) => h("option", { value: v, text: c.label }))),
    tag: h("select", {}, h("option", { value: "", text: "Todas las etiquetas" }), Object.entries(TAGS).map(([v, t]) => h("option", { value: v, text: t.label }))),
    cat: categorySelect(cats),
    via: h("select", {}, [["", "Todas las fuentes"], ["search", "Búsqueda diaria"], ["radar", "Radar"], ["popular", "Populares"], ["manual", "Buscador"], ["related", "Relacionados"]].map(([v, l]) => h("option", { value: v, text: l }))),
    q: h("input", { type: "search", placeholder: "Filtrar por título" }),
    approved: h("input", { type: "checkbox" })
  };
  const reload = () => { offset = 0; items = []; load(f); };
  Object.values(f).forEach((c) => c.addEventListener("change", reload));
  clear(root).append(
    h("div", { class: "panel-head" }, h("h2", { text: "Outliers detectados" }),
      h("button", { type: "button", class: "ghost small", text: "Exportar CSV", onclick: exportCsv })),
    h("div", { class: "filters" },
      field("Periodo", f.days), field("Clase", f.cls), field("Etiqueta", f.tag), field("Sector", f.cat), field("Fuente", f.via), field("Título", f.q),
      h("label", { class: "inline-check" }, f.approved, " Solo ≈ aprobado")),
    h("div", { id: "olStatus", class: "status" }),
    h("div", { id: "olList", class: "results" }),
    h("div", { class: "more-wrap" }, h("button", { id: "olMore", type: "button", class: "show-more hidden", text: "Cargar más", onclick: (e) => busy(e.currentTarget, () => load(f)) })),
    experiment()
  );
  await load(f);
}

async function load(f) {
  const st = root.querySelector("#olStatus");
  status(st, "Cargando…", "loading");
  try {
    const res = await api("outliers", { params: { days: f.days.value, cls: f.cls.value, tag: f.tag.value, category: f.cat.value, via: f.via.value, q: f.q.value.trim(), approved: f.approved.checked ? "1" : "", limit: PAGE, offset } });
    items.push(...res.outliers);
    offset += PAGE;
    const list = root.querySelector("#olList");
    if (offset === PAGE) clear(list);
    res.outliers.forEach((o) => list.append(outlierCard(o, { onRelated: related })));
    if (!items.length) list.append(empty("Sin outliers con estos filtros."));
    status(st, items.length ? `${items.length} outliers` : "");
    root.querySelector("#olMore").classList.toggle("hidden", res.outliers.length < PAGE);
  } catch (err) {
    status(st, err.message, "error");
  }
}

function exportCsv() {
  downloadCsv("outliers.csv", [["video_id", "titulo", "canal", "subs", "vistas", "clase", "etiquetas", "score", "z", "base", "v_por_sub", "sector", "fuente", "query", "dia", "url"],
    ...items.map((o) => [o.id, o.title, o.channelTitle, o.subs, o.views, o.cls, (o.tags || []).join(" "), o.score?.toFixed(2), o.z?.toFixed(2) ?? "", o.basis, o.viewsPerSub?.toFixed(2), o.categoryId, o.via, o.query, o.day, `https://youtu.be/${o.id}`])]);
}

// ---------------------------------------------------------------------------
// Experimento
// ---------------------------------------------------------------------------

function experiment() {
  const ta = h("textarea", { rows: 5, placeholder: "Pega URLs o IDs de videos (uno por línea), p. ej. los de tu hoja “results” antigua" });
  const out = h("div", { class: "exp-out" });
  const st = h("div", { class: "status" });
  const run = async () => {
    const ids = [...new Set(ta.value.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean))].slice(0, 500);
    if (!ids.length) return;
    const rows = [];
    for (let i = 0; i < ids.length; i += 25) {
      status(st, `Analizando ${Math.min(i + 25, ids.length)} de ${ids.length}…`, "loading");
      const res = await api("experiment", { method: "POST", body: { ids: ids.slice(i, i + 25) } });
      rows.push(...res.rows);
    }
    status(st, "");
    renderExperiment(out, rows);
    refreshQuota();
  };
  return h("details", { class: "box exp" },
    h("summary", { text: "Experimento: fórmula vieja vs nueva" }),
    h("p", { class: "hint", text: "Recalcula videos con la regla anterior (vistas ≥ subs + 1.000) y con la nueva (línea base del canal + clases). Cuesta ~1 unidad por 50 videos + 2 por canal. No guarda outliers." }),
    ta,
    h("div", { class: "row" }, h("button", { type: "button", text: "Comparar", onclick: (e) => busy(e.currentTarget, run) })),
    st, out);
}

function renderExperiment(out, rows) {
  const n = (f) => rows.filter(f).length;
  const oldYes = n((r) => r.old.outlier);
  const fp = n((r) => r.old.outlier && r.new.decision === "reject");
  const both = n((r) => r.old.outlier && r.new.decision === "outlier");
  const newOnly = n((r) => !r.old.outlier && r.new.decision === "outlier");
  clear(out).append(
    h("div", { class: "kpis" },
      kpi(rows.length, "videos"), kpi(oldYes, "outliers con la regla vieja"), kpi(both, "siguen siendo outliers"),
      kpi(fp, `falsos positivos (${oldYes ? Math.round((fp / oldYes) * 100) : 0} %)`, "bad"), kpi(newOnly, "nuevos que la vieja no veía", "good")),
    h("div", { class: "table-wrap" }, h("table", { class: "queue-table" },
      h("thead", {}, h("tr", {}, ["Video", "Canal", "Vistas", "Vieja", "Nueva", "Motivo"].map((t) => h("th", { text: t })))),
      h("tbody", {}, rows.map((r) => h("tr", { class: r.old.outlier && r.new.decision === "reject" ? "fp" : "" },
        h("td", {}, h("a", { href: `https://youtu.be/${r.id}`, target: "_blank", rel: "noopener", text: r.title })),
        h("td", { text: `${r.channelTitle} (${compact(r.subs)})` }),
        h("td", { text: compact(r.views) }),
        h("td", { text: r.old.outlier ? `Sí ${x1(r.old.ratio)}` : "No" }),
        h("td", {}, r.new.decision === "outlier" ? [clsBadge(r.new.cls), ` ${x1(r.new.score)}`] : r.new.decision === "skipped" ? "Reintentar" : "No"),
        h("td", { class: "muted small", text: r.new.reason || (r.new.basis === "canal" ? `mediana ${compact(r.new.median)}, z ${r.new.z?.toFixed(1)}` : "") })
      )))
    )),
    h("button", { type: "button", class: "ghost small", text: "Descargar CSV", onclick: () => downloadCsv("experimento.csv", [["video", "titulo", "canal", "subs", "vistas", "vieja", "ratio_vieja", "nueva", "clase", "etiquetas", "score", "z", "motivo"],
      ...rows.map((r) => [r.id, r.title, r.channelTitle, r.subs, r.views, r.old.outlier ? "si" : "no", r.old.ratio, r.new.decision, r.new.cls || "", r.new.score?.toFixed?.(2) || "", r.new.z?.toFixed?.(2) || "", r.new.reason || ""])]) })
  );
}

function kpi(v, label, cls = "") {
  return h("div", { class: `kpi ${cls}` }, h("b", { text: String(v) }), h("span", { text: label }));
}
