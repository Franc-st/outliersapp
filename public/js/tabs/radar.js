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

function render(cats) {
  const cls = h("select", {}, h("option", { value: "", text: "Todas las clases" }), Object.entries(CLASSES).map(([v, c]) => h("option", { value: v, text: c.label })));
  const cat = categorySelect(cats);
  const onlyActive = h("input", { type: "checkbox", checked: true });
  const onlyHot = h("input", { type: "checkbox" });
  const input = h("input", { type: "text", placeholder: "@handle, URL o ID (UC…) del canal" });
  const addCat = categorySelect(cats, "", { all: "Sin sector" });
  [cls, cat, onlyActive, onlyHot].forEach((c) => c.addEventListener("change", load));
  root._filters = { cls, cat, onlyActive, onlyHot };
  clear(root).append(
    h("div", { class: "panel-head" },
      h("div", {}, h("h2", { text: "Radar de canales" }),
        h("p", { class: "muted", text: "Todo canal que produce un outlier entra aquí. Cada día se revisan sus subidas nuevas: es la fuente más barata de outliers. \"En racha\" marca los canales que ganan suscriptores muy rápido aunque no tengan outliers: canales constantes que vale la pena estudiar." }))),
    h("div", { class: "box row" }, input, addCat,
      h("button", { type: "button", text: "Vigilar canal", onclick: (e) => busy(e.currentTarget, async () => {
        const res = await api("channels", { method: "POST", body: { channel: input.value, categoryId: addCat.value } });
        toast(`Vigilando ${res.channel.title} (${compact(res.channel.subs)} subs).`);
        input.value = "";
        refreshQuota();
        await load();
      }) })),
    h("div", { class: "filters" }, field("Clase", cls), field("Sector", cat), h("label", { class: "inline-check" }, onlyActive, " Solo activos"), h("label", { class: "inline-check" }, onlyHot, " Solo en racha")),
    h("div", { id: "rdStatus", class: "status" }),
    h("div", { id: "rdList", class: "table-wrap wide" })
  );
}

async function load() {
  const { cls, cat, onlyActive, onlyHot } = root._filters;
  const st = root.querySelector("#rdStatus");
  status(st, "Cargando…", "loading");
  try {
    const params = { cls: cls.value, active: onlyActive.checked ? "1" : "", hot: onlyHot.checked ? "1" : "" };
    if (cat.value) params.category = cat.value;
    const res = await api("channels", { params });
    status(st, res.channels.length ? `${res.channels.length} canales · ${res.hotCount || 0} en racha` : "");
    const box = clear(root.querySelector("#rdList"));
    if (!res.channels.length) { box.append(empty(onlyHot.checked ? "Ningún canal en racha todavía: el crecimiento se mide tras 7 días en el radar." : "El radar se llena solo con cada outlier encontrado. También puedes añadir canales a mano.")); return; }
    const growth = (g) => (g == null ? "—" : `${g >= 0 ? "+" : ""}${compact(g)}`);
    box.append(h("table", { class: "queue-table" },
      h("thead", {}, h("tr", {}, ["Canal", "Clase", "Sector", "Subs", "+7 d", "+30 d", "Edad", "Outliers", "Revisado", ""].map((t) => h("th", { text: t })))),
      h("tbody", {}, res.channels.map((c) => h("tr", { class: c.active ? "" : "muted" },
        h("td", {}, h("a", { href: `https://www.youtube.com/channel/${encodeURIComponent(c.id)}`, target: "_blank", rel: "noopener", text: c.title || c.id }),
          c.hot ? h("span", { class: "cls cls-hot", title: "Gana suscriptores muy rápido (ver umbrales en Configuración).", text: "En racha" }) : null),
        h("td", {}, clsBadge(c.cls) || "—"),
        h("td", { class: "small", text: categoryName(c.categoryId) }),
        h("td", { text: compact(c.subs) }),
        h("td", { class: c.growth7d > 0 ? "accent" : "", text: growth(c.growth7d) }),
        h("td", { class: c.growth30d > 0 ? "accent" : "", text: growth(c.growth30d) }),
        h("td", { class: "small", text: c.ageMonths == null ? "—" : c.ageMonths < 24 ? `${Math.round(c.ageMonths)} m` : `${Math.round(c.ageMonths / 12)} a` }),
        h("td", { text: String(c.outliers) }),
        h("td", { class: "small", text: c.lastChecked ? ago(c.lastChecked) : "nunca" }),
        h("td", { class: "q-actions" },
          h("button", { type: "button", class: "ghost", text: c.active ? "Pausar" : "Activar",
            onclick: (e) => busy(e.currentTarget, async () => { await api("channels", { method: "PATCH", body: { channelId: c.id, active: !c.active } }); await load(); }) }),
          h("button", { type: "button", class: "ghost danger", text: "✕", title: "Dejar de vigilar",
            onclick: (e) => busy(e.currentTarget, async () => { await api("channels", { method: "DELETE", params: { channelId: c.id } }); await load(); }) }))
      )))
    ));
  } catch (err) {
    status(st, err.message, "error");
  }
}
