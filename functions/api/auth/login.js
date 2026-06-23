import { getConfig, getUserByEmail, hashPassword, json, normalizeEmail, publicUser, signToken } from "../_auth.js";

export async function onRequestPost(context) {
  try {
    const { sheetsUrl, authSecret } = getConfig(context.env);
    const body = await context.request.json();
    const email = normalizeEmail(body.email);
    const password = String(body.password || "");
    const user = await getUserByEmail(sheetsUrl, email);

    if (!user) return json({ ok: false, error: "Email o contraseña incorrectos." }, 401);
    const passwordHash = await hashPassword(password, user.salt);
    if (passwordHash !== user.passwordHash) return json({ ok: false, error: "Email o contraseña incorrectos." }, 401);

    const safeUser = publicUser(user);
    const token = await signToken(safeUser, authSecret);
    return json({ ok: true, token, user: safeUser });
  } catch (err) {
    return json({ ok: false, error: String(err.message || err) }, 500);
  }
}
