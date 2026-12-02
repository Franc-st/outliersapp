import { HttpError, authed, encryptSecret, handle, json, readJson } from "../../lib/core.js";

/** Actualiza nombre y/o Claude API Key (se guarda cifrada; nunca vuelve en claro). */
export const onRequestPost = handle(async (context) => {
  const ctx = await authed(context);
  const body = await readJson(context.request);
  const stmts = [];
  if (typeof body.name === "string") stmts.push(["UPDATE users SET name = ? WHERE id = ?", body.name.trim().slice(0, 80), ctx.user.id]);
  if (typeof body.claudeKey === "string") {
    const key = body.claudeKey.trim();
    if (!key) {
      stmts.push(["UPDATE users SET claude_key_enc = NULL, claude_key_last4 = NULL WHERE id = ?", ctx.user.id]);
    } else {
      if (!key.startsWith("sk-ant-")) throw new HttpError(400, "La Claude API Key debe empezar por sk-ant-.");
      stmts.push(["UPDATE users SET claude_key_enc = ?, claude_key_last4 = ? WHERE id = ?", await encryptSecret(ctx.env, key), key.slice(-4), ctx.user.id]);
    }
  }
  if (stmts.length) await ctx.db.batch(stmts);
  return json({ ok: true });
});
