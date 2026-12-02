import { Budget, Db, HttpError, handle, hashPassword, json, normalizeEmail, readJson, requireSecret, safeEqual, signToken } from "../../../lib/core.js";

export const onRequestPost = handle(async ({ env, request }) => {
  const db = new Db(env.DB, new Budget());
  const body = await readJson(request);
  const row = await db.first("SELECT id, email, name, salt, password_hash FROM users WHERE email = ?", normalizeEmail(body.email));
  const hash = await hashPassword(String(body.password || ""), row?.salt || "x");
  if (!row || !(await safeEqual(hash, row.password_hash))) throw new HttpError(401, "Email o contraseña incorrectos.");
  const user = { id: row.id, email: row.email, name: row.name || "" };
  return json({ ok: true, token: await signToken(user, requireSecret(env, "AUTH_SECRET")), user });
});
