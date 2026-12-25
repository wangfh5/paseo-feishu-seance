type Config = {
  appId: string;
  appSecret: string;
  chatId: string;
  allowedChatIds?: string[];
};

export function resolveConfigPath(
  override: string | undefined, current: string, legacy: string, exists: (path: string) => boolean,
): string {
  return override ?? (exists(current) || !exists(legacy) ? current : legacy);
}

const nonempty = (v: unknown) => typeof v === "string" && v.trim().length > 0;

export function loadFeishuConfig(path: string, read: () => unknown): Config | null {
  const invalid = (detail: string) => new Error(`[feishu-seance] Invalid config at ${path} — ${detail}`);
  let raw: unknown;
  try {
    raw = read();
  } catch (error) {
    // Native JSON errors may include a source excerpt containing appSecret.
    if (error instanceof SyntaxError) {
      const position = error.message.match(/\bline \d+ column \d+\b/i)?.[0] ??
        error.message.match(/\bposition \d+\b/i)?.[0];
      throw invalid(position ? `syntax error at ${position}` : "syntax error");
    }
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") return null;
    throw invalid(code && /^E[A-Z]+$/.test(code) ? `cannot read file (${code})` : "cannot read file");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid("expected an object");
  const fields = raw as Record<string, unknown>;
  for (const key of ["appId", "appSecret", "chatId"]) {
    if (!nonempty(fields[key])) throw invalid(`${key} must be a non-empty string`);
  }
  const list = fields.allowedChatIds;
  if (list !== undefined && (!Array.isArray(list) || !list.every(nonempty))) {
    throw invalid("allowedChatIds must be an array of non-empty strings");
  }
  return raw as Config;
}
