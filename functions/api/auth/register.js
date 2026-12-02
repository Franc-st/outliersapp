import { Budget, Db, HttpError, handle, hashPassword, json, normalizeEmail, nowIso, randomId, readJson, requireSecret, signToken } from "../../../lib/core.js";

export const onRequestPost = handle(async ({ env, request }) => {
  const db = new Db(env.DB, new Budget());
  const body = await readJson(request);
  const email = normalizeEmail(body.email);
  const name = String(body.name || "").trim().slice(0, 80);
  const password = String(body.password || "");
  if (!email.includes("@")) throw new HttpError(400, "Email inválido.");
  if (password.length < 8) throw new HttpError(400, "La contraseña debe tener al menos 8 caracteres.");
  if (await db.first("SELECT id FROM users WHERE email = ?", email)) throw new HttpError(409, "Ya existe una cuenta con ese email.");

  const user = { id: randomId("usr_", 18), email, name };
  const salt = randomId("", 16);
  const hash = await hashPassword(password, salt);
  const now = nowIso();
  await db.batch([
    ["INSERT INTO users (id, email, name, salt, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)", user.id, email, name, salt, hash, now],
    ["INSERT INTO workspaces (id, user_id, name, settings, created_at) VALUES (?, ?, ?, ?, ?)", randomId("ws_"), user.id, "Mi canal", "{}", now]
  ]);
  return json({ ok: true, token: await signToken(user, requireSecret(env, "AUTH_SECRET")), user });
});
