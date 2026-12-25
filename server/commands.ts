export interface Command {
  usage: string;
  takesArgument?: boolean;
  run: (argument: string) => string | Promise<string>;
}

const NOT_FORWARDED = "命令后面的文字没有发给 agent。";

// Undefined means the whole message (including any images) belongs to the agent.
export async function dispatchCommand(
  text: string,
  commands: Record<string, Command>,
  hasImages = false,
): Promise<string | undefined> {
  if (hasImages) return;
  // Phone keyboards may capitalize the first letter or produce a full-width slash.
  const match = /^[/／](\S+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return;
  const name = match[1].toLowerCase();
  const argument = match[2] ?? "";
  if (name === "help") {
    return [
      "**飞书通灵**",
      "/help 查看命令",
      ...Object.values(commands).map((command) => command.usage),
      "普通消息会打断正在执行的任务。点击 Paseo 输入框上方的「通灵中」可归位。",
      ...(argument ? [NOT_FORWARDED] : []),
    ].join("\n");
  }
  if (!Object.hasOwn(commands, name)) return;
  const command = commands[name];
  if (argument && !command.takesArgument) return `用法：${command.usage}\n${NOT_FORWARDED}`;
  return command.run(argument);
}
