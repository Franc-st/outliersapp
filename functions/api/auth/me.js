import { json, requireUser } from "../_auth.js";

export async function onRequestGet(context) {
  try {
    const user = await requireUser(context);
    return json({ ok: true, user });
  } catch (err) {
    return json({ ok: false, error: String(err.message || err) }, 401);
  }
}
