// Arranque: sesión, selector de cliente y pestañas.
import { api, onChange, refreshMe, setToken, setWorkspace, state } from "./api.js";
import { $, $$, busy, h, status, toast } from "./ui.js";
import { refreshQuota } from "./quota.js";
import * as ideas from "./tabs/ideas.js";
import * as search from "./tabs/search.js";
import * as outliers from "./tabs/outliers.js";
import * as queries from "./tabs/queries.js";
import * as radar from "./tabs/radar.js";
import * as history from "./tabs/history.js";
import * as settings from "./tabs/settings.js";

const TABS = { ideas, search, outliers, queries, radar, history, settings };
const TAB_KEY = "outliers.tab";
const mounted = new Set();
let current = "";

function savedTab() { try { return localStorage.getItem(TAB_KEY) || "ideas"; } catch { return "ideas"; } }

function showTab(name, opts) {
  if (!TABS[name]) name = "ideas";
  current = name;
  try { localStorage.setItem(TAB_KEY, name); } catch { /* nada */ }
  $$(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  $$(".tab-panel").forEach((p) => p.classList.toggle("hidden", p.dataset.tab !== name));
  const panel = $(`#tab-${name}`);
  if (!mounted.has(name)) { TABS[name].mount(panel, { showTab }); mounted.add(name); }
  TABS[name].show?.(opts);
}

function renderWsSelect() {
  const sel = $("#wsSelect");
  sel.replaceChildren(...state.me.workspaces.map((w) => h("option", { value: w.id, text: w.name, selected: w.id === state.wsId })));
}

async function enterApp() {
  await refreshMe();
  $("#authView").classList.add("hidden");
  $("#appView").classList.remove("hidden");
  $("#sessionBar").classList.remove("hidden");
  renderWsSelect();
  refreshQuota();
  showTab(savedTab());
}

function showAuth(msg) {
  $("#appView").classList.add("hidden");
  $("#sessionBar").classList.add("hidden");
  $("#authView").classList.remove("hidden");
  if (msg) status($("#authStatus"), msg, "error");
}

function wireAuth() {
  const submit = (formId, path, body) => {
    const form = $(formId);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      await busy(form.querySelector("button"), async () => {
        status($("#authStatus"), "");
        const res = await api(path, { method: "POST", body: body(data) });
        setToken(res.token);
        form.reset();
        if (res.report) {
          const r = res.report;
          toast(`Importado: key YouTube ${r.youtubeKey === true ? "✓" : r.youtubeKey || "—"} · Claude ${r.claudeKey ? "✓" : "—"} · ${r.historyGroups} búsquedas del historial`);
        }
        await enterApp();
      });
    });
  };
  submit("#loginForm", "auth/login", (d) => ({ email: d.email, password: d.password })); // pragma: allow-secret
  submit("#registerForm", "auth/register", (d) => ({ name: d.name, email: d.email, password: d.password })); // pragma: allow-secret
  submit("#importForm", "admin/import-sheets", (d) => ({ sheetsUrl: d.sheetsUrl.trim(), email: d.email, password: d.password })); // pragma: allow-secret
}

function init() {
  wireAuth();
  $$(".tab-btn").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
  $("#logoutBtn").addEventListener("click", () => { setToken(""); state.me = null; mounted.clear(); $$(".tab-panel").forEach((p) => p.replaceChildren()); showAuth(); });
  $("#wsSelect").addEventListener("change", (e) => setWorkspace(e.target.value));

  onChange((what) => {
    if (what === "logout") { mounted.clear(); $$(".tab-panel").forEach((p) => p.replaceChildren()); showAuth("Tu sesión expiró. Entra de nuevo."); }
    if (what === "workspace") {
      // Al cambiar de cliente se vuelven a montar las pestañas con sus datos
      mounted.clear();
      $$(".tab-panel").forEach((p) => p.replaceChildren());
      refreshQuota();
      showTab(current);
    }
    if (what === "workspaces") renderWsSelect();
  });

  if (state.token) enterApp().catch((err) => showAuth(err.status === 401 ? "" : err.message));
  else showAuth();
}

init();
