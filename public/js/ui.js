// Utilidades de interfaz. Todo el texto entra con textContent (nunca innerHTML con datos).
import { categoryName } from "./api.js";

export function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (k in node && typeof v !== "string") node[k] = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const clear = (node) => { node.replaceChildren(); return node; };

const nf = new Intl.NumberFormat("es");
const cf = new Intl.NumberFormat("es", { notation: "compact", maximumFractionDigits: 1 });
export const fmt = (n) => (n === null || n === undefined || Number.isNaN(n) ? "—" : nf.format(n));
export const compact = (n) => (n === null || n === undefined || Number.isNaN(n) ? "—" : cf.format(n));
export const x1 = (n) => (n === null || n === undefined ? "—" : `×${(Math.round(n * 10) / 10).toLocaleString("es")}`);

export function ago(iso) {
  if (!iso) return "—";
  const d = (Date.now() - new Date(iso).getTime()) / 86400000;
  if (d < 1) return "hoy";
  if (d < 2) return "ayer";
  if (d < 30) return `hace ${Math.floor(d)} días`;
  if (d < 365) return `hace ${Math.floor(d / 30)} meses`;
  return `hace ${(d / 365).toFixed(1).replace(".", ",")} años`;
}

export function duration(sec) {
  if (!sec) return "";
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

export const CLASSES = {
  emergente: { label: "Emergente", hint: "Menos de 1.000 subs, un video de 100.000+ vistas y línea base de al menos 1.000." },
  pequeno: { label: "Pequeño", hint: "1.000 a 20.000 subs. Video 3× o más sobre su media (línea base mínima 2.000), constante (z 2,5) o 10×+, y con más vistas que subs." },
  mediano: { label: "Mediano", hint: "20.000 a 50.000 subs. Video 3× o más sobre su media (línea base mínima 3.000), constante (z 2,5) o 10×+, y con más vistas que subs." },
  grande: { label: "Grande", hint: "Más de 50.000 subs. Video 3× o más sobre su media (línea base mínima 3.000), constante (z 2,5) o 10×+, y con más vistas que subs." }
};

export const TAGS = {
  nuevo: { label: "Nuevo", hint: "El canal empezó a publicar hace 6 meses o menos." },
  exitos_sueltos: { label: "Éxitos sueltos", hint: "Video típico flojo (línea base de 1.000 hasta el piso de su clase) pero 3 o más videos de 10× su media y 20.000+ vistas en los últimos 90 días; o canal con pocos videos y un video de 20.000+ vistas que supera sus subs y su media." },
  en_racha: { label: "En racha", hint: "Sus suscriptores están creciendo rápido." }
};

export function tagBadges(tags) {
  return (tags || []).map((t) => h("span", { class: `tag tag-${t}`, title: TAGS[t]?.hint || "", text: TAGS[t]?.label || t }));
}

// Clases de versiones anteriores (ideas guardadas antes del cambio a clases por tamaño)
const LEGACY = { nuevo_monetizado: "pequeno", consolidado_mediano: "mediano", consolidado: "grande", exitos_sueltos: "pequeno" };

export function clsBadge(cls) {
  if (!cls) return null;
  cls = LEGACY[cls] || cls;
  return h("span", { class: `cls cls-${cls}`, title: CLASSES[cls]?.hint || "", text: CLASSES[cls]?.label || cls });
}

let toastTimer;
export function toast(msg, type = "ok") {
  let t = $("#toast");
  if (!t) { t = h("div", { id: "toast", role: "status", "aria-live": "polite" }); document.body.append(t); }
  t.className = `toast ${type}`;
  t.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hide"), type === "err" ? 7000 : 3500);
}

/** Desactiva el botón mientras corre fn; muestra errores en un toast. */
export async function busy(btn, fn) {
  const label = btn?.textContent;
  if (btn) { btn.disabled = true; btn.replaceChildren(h("span", { class: "spinner" }), label); }
  try {
    return await fn();
  } catch (err) {
    toast(err.message || String(err), "err");
    return undefined;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = label; }
  }
}

export function status(node, msg, type = "") {
  node.className = `status ${type}`;
  node.replaceChildren(type === "loading" ? h("span", { class: "spinner" }) : "", msg || "");
}

export function empty(msg) {
  return h("p", { class: "empty", text: msg });
}

/** Tarjeta de outlier (buscador, outliers, relacionados). */
export function outlierCard(o, { onRelated } = {}) {
  const url = `https://www.youtube.com/watch?v=${encodeURIComponent(o.id)}`;
  const scoreTitle = o.basis === "canal"
    ? `Vistas ÷ mediana de sus últimos videos. z robusto ${o.z?.toFixed?.(1) ?? "—"}.`
    : "Sin línea base suficiente: vistas ÷ suscriptores.";
  const body = h("div", { class: "card-body" },
    h("div", { class: "card-tags" },
      clsBadge(o.cls),
      ...tagBadges(o.tags),
      o.mega ? h("span", { class: "tag mega", text: "MEGA", title: "×10 o más sobre su canal" }) : null,
      o.approved ? h("span", { class: "tag approved", text: "≈ aprobado", title: `Parecido a: ${o.approved.title}` }) : null,
      o.categoryId ? h("span", { class: "tag", text: categoryName(o.categoryId) }) : null
    ),
    h("div", { class: "card-title" }, h("a", { href: url, target: "_blank", rel: "noopener", text: o.title })),
    h("div", { class: "card-channel", text: `${o.channelTitle || ""} · ${compact(o.subs)} subs${o.channelAgeMonths != null ? ` · canal de ${o.channelAgeMonths < 24 ? `${Math.round(o.channelAgeMonths)} meses` : `${Math.round(o.channelAgeMonths / 12)} años`}` : ""}` }),
    h("div", { class: "card-stats" },
      h("span", { class: "stat", title: scoreTitle }, h("b", { text: x1(o.score) }), o.basis === "canal" ? " su media" : " subs"),
      o.z != null ? h("span", { class: "stat", title: "Desviaciones sobre lo normal del canal" }, "z ", h("b", { text: o.z.toFixed(1) })) : null,
      h("span", { class: "stat" }, h("b", { text: compact(o.views) }), " vistas"),
      h("span", { class: "stat", title: "Vistas por suscriptor" }, h("b", { text: x1(o.viewsPerSub) }), " v/sub")
    ),
    h("div", { class: "card-date", text: `${ago(o.publishedAt)}${o.query ? ` · “${o.query}”` : ""}${o.via ? ` · ${o.via}` : ""}` })
  );
  if (onRelated) {
    const box = h("div", { class: "related" });
    const btn = h("button", { class: "related-btn", type: "button", text: "Buscar outliers del mismo tema (~110 u.)" });
    btn.addEventListener("click", () => onRelated(o, box, btn));
    box.append(btn);
    body.append(box);
  }
  return h("article", { class: "card" },
    h("a", { class: "thumb-wrap", href: url, target: "_blank", rel: "noopener" },
      o.thumb ? h("img", { src: o.thumb, alt: "", loading: "lazy" }) : null,
      o.durationSec ? h("span", { class: "thumb-duration", text: duration(o.durationSec) }) : null,
      h("span", { class: "thumb-ratio", text: x1(o.score) })
    ),
    body
  );
}

export function chipBar(options, current, onPick) {
  const bar = h("div", { class: "chips" });
  for (const opt of options) {
    bar.append(h("button", {
      type: "button", class: `chip${opt.value === current ? " active" : ""}`, text: opt.label,
      onclick: () => onPick(opt.value)
    }));
  }
  return bar;
}

export function categorySelect(categories, value = "", { all = "Todos los sectores", id } = {}) {
  return h("select", { id },
    h("option", { value: "", text: all }),
    categories.map((c) => h("option", { value: c.id, text: c.title, selected: c.id === String(value) }))
  );
}

export function field(label, control, hint) {
  return h("label", { class: "field" }, h("span", { class: "field-label", text: label }), control, hint ? h("small", { class: "hint", text: hint }) : null);
}

/** Descarga un CSV generado en el navegador. */
export function downloadCsv(name, rows) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const blob = new Blob(["﻿" + rows.map((r) => r.map(esc).join(",")).join("\n")], { type: "text/csv" });
  const a = h("a", { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
}

/** CSV simple con comillas. Devuelve array de filas. */
export function parseCsv(text) {
  const rows = []; let row = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === "," || c === ";" || c === "\t") { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cur); rows.push(row); row = []; cur = "";
    } else cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((v) => v.trim()));
}
