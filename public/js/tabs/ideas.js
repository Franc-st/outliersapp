// Ideas del día: lo que el estratega revisa cada mañana.
import { api, categoryName, loadCategories, ws } from "../api.js";
import { CLASSES, ago, busy, chipBar, clear, clsBadge, compact, empty, h, status, toast, x1 } from "../ui.js";

let root, view = "today", day = "", data = null;

const VIEWS = [
  { value: "today", label: "Nuevas" },
  { value: "medium", label: "Mediano plazo" },
  { value: "approved", label: "Aprobadas" },
  { value: "never", label: "Nunca" },
  { value: "day", label: "Por día" }
];

export function mount(el) {
  root = el;
}

export async function show() {
  await loadCategories();
  render();
  await Promise.all([loadIdeas(), loadStatus()]);
}

function render() {
  clear(root).append(
    h("div", { class: "panel-head" },
      h("div", {},
        h("h2", { text: "Ideas validadas" }),
        h("p", { class: "muted", text: "Cada idea sale de outliers reales. Aprueba, guarda para más adelante o descarta para siempre." })
      ),
      h("div", { class: "actions" },
        h("button", { type: "button", class: "ghost", text: "Generar ideas ahora", onclick: (e) => busy(e.currentTarget, runIdeas) })
      )
    ),
    h("div", { id: "runStatus", class: "run-status" }),
    h("div", { id: "ideaViews" }),
    h("div", { id: "ideasStatus", class: "status" }),
    h("div", { id: "ideasList", class: "ideas-list" })
  );
  renderViews();
}

function renderViews() {
  const counts = data?.counts || {};
  const opts = VIEWS.map((v) => ({
    ...v,
    label: v.value === "today" ? `${v.label} (${counts.new || 0})`
      : v.value === "medium" ? `${v.label} (${counts.medium || 0})`
        : v.value === "approved" ? `${v.label} (${counts.approved || 0})`
          : v.value === "never" ? `${v.label} (${counts.never || 0})` : v.label
  }));
  const box = root.querySelector("#ideaViews");
  const bar = chipBar(opts, view, (v) => { view = v; loadIdeas(); });
  if (view === "day" && data?.days?.length) {
    const sel = h("select", { class: "small", onchange: (e) => { day = e.target.value; loadIdeas(); } },
      data.days.map((d) => h("option", { value: d.day, text: `${d.day} (${d.n})`, selected: d.day === (day || data.today) })));
    bar.append(sel);
  }
  clear(box).append(bar);
}

async function loadIdeas() {
  const st = root.querySelector("#ideasStatus");
  status(st, "Cargando ideas…", "loading");
  try {
    data = await api("ideas", { params: { view, day: view === "day" ? day : "" } });
    status(st, "");
    renderViews();
    renderList();
  } catch (err) {
    status(st, err.message, "error");
  }
}

function renderList() {
  const list = clear(root.querySelector("#ideasList"));
  if (!data.ideas.length) {
    const msg = {
      today: "No hay ideas nuevas. Cuando la corrida diaria encuentre outliers, Claude las agrupará aquí (o pulsa “Generar ideas ahora”).",
      medium: "Nada en el backlog de mediano plazo.",
      approved: "Aún no has aprobado ideas.",
      never: "No has descartado ninguna idea.",
      day: "Sin ideas ese día."
    }[view];
    list.append(empty(msg));
    return;
  }
  data.ideas.forEach((idea) => list.append(ideaCard(idea)));
}

function ideaCard(idea) {
  const card = h("article", { class: `idea status-${idea.status}` });
  const actions = h("div", { class: "idea-actions" });
  const act = (action, label, cls, extra) => h("button", {
    type: "button", class: cls, text: label,
    onclick: (e) => busy(e.currentTarget, async () => {
      let topic;
      if (action === "never") {
        topic = window.prompt("¿Qué tema bloqueas? Claude no volverá a proponerlo.", idea.angle || idea.title);
        if (topic === null) return;
      }
      await api("ideas", { method: "POST", body: { id: idea.id, action, topic } });
      toast(extra);
      await loadIdeas();
    })
  });
  if (idea.status === "new") {
    actions.append(
      act("approve", "Aprobar", "", "Aprobada: pasa a tus títulos aprobados."),
      act("medium", `Mediano plazo (${ws()?.settings.ideas.revisitWeeks || 6} sem.)`, "ghost", "Guardada: volverá a aparecer más adelante."),
      act("never", "Nunca", "ghost danger", "Tema bloqueado.")
    );
  } else {
    actions.append(act("reset", "Deshacer", "ghost small", "Vuelve a nuevas."));
  }

  const meta = h("div", { class: "idea-meta" },
    idea.classes.map((c) => clsBadge(c)),
    idea.categoryId ? h("span", { class: "tag", text: categoryName(idea.categoryId) }) : null,
    idea.resurfaced ? h("span", { class: "tag gold", text: "Vuelve del backlog" }) : null,
    idea.status === "medium" && idea.revisitAt ? h("span", { class: "tag", text: `Vuelve el ${idea.revisitAt}` }) : null,
    h("span", { class: "muted small", text: idea.day })
  );

  const sources = h("div", { class: "idea-sources" },
    idea.sources.map((s) => h("a", { class: "source", href: `https://www.youtube.com/watch?v=${encodeURIComponent(s.id)}`, target: "_blank", rel: "noopener" },
      s.thumb ? h("img", { src: s.thumb, alt: "", loading: "lazy" }) : h("span", { class: "noimg" }),
      h("span", { class: "source-text" },
        h("span", { class: "source-title", text: s.title }),
        h("span", { class: "muted small" }, `${s.channelTitle} · ${compact(s.subs)} subs · ${compact(s.views)} vistas · `,
          h("b", { class: "accent", text: x1(s.score) }), s.cls ? ` · ${CLASSES[s.cls]?.label || s.cls}` : "")
      )
    ))
  );

  card.append(
    meta,
    h("h3", { class: "idea-title", text: idea.title }),
    idea.angle ? h("p", {}, h("b", { text: "Ángulo: " }), idea.angle) : null,
    idea.pattern ? h("p", {}, h("b", { text: "Patrón: " }), idea.pattern) : null,
    idea.why ? h("p", { class: "muted" }, h("b", { text: "Por qué funciona: " }), idea.why) : null,
    idea.adaptations.length ? h("ul", { class: "adaptations" }, idea.adaptations.map((a) => h("li", { text: a }))) : null,
    h("details", { class: "idea-src-box" }, h("summary", { text: idea.sources.length === 1 ? "1 video que lo respalda" : `${idea.sources.length} videos que lo respaldan` }), sources),
    actions
  );
  return card;
}

async function runIdeas() {
  const res = await api("ideas/run", { method: "POST" });
  toast(res.message);
  view = "today";
  await Promise.all([loadIdeas(), loadStatus()]);
}

async function loadStatus() {
  const box = root.querySelector("#runStatus");
  try {
    const s = await api("status");
    const run = s.runs.find((r) => r.day === s.today);
    const jobs = s.jobs.reduce((acc, j) => { acc[j.status] = (acc[j.status] || 0) + j.n; return acc; }, {});
    const c = s.counts;
    const keysOk = s.keys.some((k) => k.enabled);
    const line = !keysOk
      ? "Añade al menos una API key de YouTube en Configuración para activar la búsqueda diaria."
      : run?.planned?.error
        ? `Hoy no se pudo planificar: ${run.planned.error}`
        : run
          ? `Corrida de hoy: ${run.planned?.searches ?? 0} búsquedas · ${run.planned?.radarChannels ?? 0} canales del radar · ${run.planned?.popular ?? 0} populares · ${jobs.queued || 0} en cola · ${jobs.done || 0} hechos${jobs.failed ? ` · ${jobs.failed} con error` : ""}${run.ideas_at ? ` · ideas ${ago(run.ideas_at)}` : ""}`
          : s.daily.enabled ? `La corrida de hoy empieza a las ${s.daily.hour}:00 (hora del cliente).` : "La corrida diaria está desactivada.";
    clear(box).append(
      h("span", { text: line }),
      h("span", { class: "muted" }, ` · ${c.outliers_today || 0} outliers hoy · ${c.pending || 0} pendientes de línea base · ${c.queries_active || 0} queries activas · ${c.radar_channels || 0} canales en radar`),
      h("span", { class: "run-actions" },
        keysOk && !run ? h("button", { type: "button", class: "ghost small", text: "Planificar hoy ya", onclick: (e) => busy(e.currentTarget, () => runAction("plan")) }) : null,
        keysOk && jobs.queued ? h("button", { type: "button", class: "ghost small", text: "Procesar cola ahora", onclick: (e) => busy(e.currentTarget, () => runAction("process")) }) : null
      )
    );
  } catch (err) {
    clear(box).append(h("span", { class: "muted", text: err.message }));
  }
}

async function runAction(action) {
  const res = await api("run", { method: "POST", body: { action } });
  const log = res.log;
  const errs = log.errors.map((e) => e.error).filter(Boolean);
  if (errs.length) toast(errs.join(" · "), "err");
  else if (action === "plan") toast(log.planned.length ? "Día planificado. El cron procesa la cola cada 2 minutos." : "Hoy ya estaba planificado.");
  else toast(`${log.jobs.length} trabajos procesados.`);
  await loadStatus();
}
