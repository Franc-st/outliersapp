// Píldora de cuota de YouTube del cliente actual (cabecera).
import { api } from "./api.js";
import { compact } from "./ui.js";

export async function refreshQuota() {
  const pill = document.querySelector("#quotaPill");
  if (!pill) return;
  try {
    const { quota, used } = (await api("keys")).totals;
    pill.textContent = quota ? `Cuota ${compact(used)} / ${compact(quota)}` : "Sin keys de YouTube";
    pill.classList.toggle("warn", !quota || used / quota > 0.9);
  } catch {
    pill.textContent = "Cuota —";
  }
}
