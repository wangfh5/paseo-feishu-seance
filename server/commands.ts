export interface Command {
  usage: string;
  takesArgument?: boolean;
  run: (argument: string) => string | Promise<string>;
}

// Undefined means the whole message (including any images) belongs to the agent.
export async function dispatchCommand(
  text: string,
  commands: Record<string, Command>,
  hasImages = false,
): Promise<string | undefined> {
  if (hasImages) return;
  const match = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return;
  const [, name, argument = ""] = match;
  if (name === "help") {
    return [
      "**飞书通灵**",
      "/help 查看命令",
      ...Object.values(commands).map((command) => command.usage),
      "普通消息会打断正在执行的任务。点击 Paseo 输入框上方的「通灵中」可归位。",
    ].join("\n");
  }
  if (!Object.hasOwn(commands, name)) return;
  const command = commands[name];
  if (argument && !command.takesArgument) return `用法：${command.usage}`;
  return command.run(argument);
}
