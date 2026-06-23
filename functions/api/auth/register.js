import { getConfig, getUserByEmail, hashPassword, json, normalizeEmail, publicUser, randomB64url, saveUser, signToken } from "../_auth.js";

export async function onRequestPost(context) {
  try {
    const { sheetsUrl, authSecret } = getConfig(context.env);
    const body = await context.request.json();
    const email = normalizeEmail(body.email);
    const name = String(body.name || "").trim();
    const password = String(body.password || "");

    if (!email || !email.includes("@")) return json({ ok: false, error: "Email invalido." }, 400);
    if (password.length < 8) return json({ ok: false, error: "La contraseña debe tener al menos 8 caracteres." }, 400);

    const existing = await getUserByEmail(sheetsUrl, email);
    if (existing) return json({ ok: false, error: "Ya existe una cuenta con ese email." }, 409);

    const salt = randomB64url(16);
    const user = {
      id: `usr_${randomB64url(18)}`,
      email,
      name,
      salt,
      passwordHash: await hashPassword(password, salt),
      createdAt: new Date().toISOString()
    };
    await saveUser(sheetsUrl, user);

    const safeUser = publicUser(user);
    const token = await signToken(safeUser, authSecret);
    return json({ ok: true, token, user: safeUser });
  } catch (err) {
    return json({ ok: false, error: String(err.message || err) }, 500);
  }
}
