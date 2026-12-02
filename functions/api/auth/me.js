import { authed, handle, json } from "../../../lib/core.js";
import { CLAUDE_MODELS, parseWorkspace } from "../../../lib/workspace.js";
import { DEFAULT_IDEAS_PROMPT, DEFAULT_TOPICAL_PROMPT } from "../../../lib/claude.js";
import { DEFAULT_THRESHOLDS } from "../../../lib/classify.js";

/** Sesión + perfil + lista de clientes (workspaces) + valores por defecto para la UI. */
export const onRequestGet = handle(async (context) => {
  const ctx = await authed(context);
  const [user, rows] = await ctx.db.batch([
    ["SELECT id, email, name, claude_key_last4 FROM users WHERE id = ?", ctx.user.id],
    ["SELECT * FROM workspaces WHERE user_id = ? ORDER BY created_at", ctx.user.id]
  ]);
  const u = user.results?.[0];
  if (!u) return json({ ok: false, error: "Sesión inválida." }, 401);
  return json({
    ok: true,
    user: { id: u.id, email: u.email, name: u.name || "", claudeKey: u.claude_key_last4 ? `••••${u.claude_key_last4}` : "" },
    workspaces: (rows.results || []).map(parseWorkspace),
    defaults: { models: CLAUDE_MODELS, thresholds: DEFAULT_THRESHOLDS, topicalPrompt: DEFAULT_TOPICAL_PROMPT, ideasPrompt: DEFAULT_IDEAS_PROMPT }
  });
});
