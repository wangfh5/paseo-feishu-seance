import { z } from "zod";
import type { Prompt, Request } from "./approvals";

const questionsSchema = z.array(z.object({
  header: z.string(),
  question: z.string().min(1),
  options: z.array(z.object({ label: z.string().min(1), description: z.string().optional() })).max(20).default([]),
  multiSelect: z.boolean().optional(),
  allowOther: z.boolean().optional(),
  isOther: z.boolean().optional(),
  allowEmpty: z.boolean().optional(),
  isSecret: z.literal(false).optional(),
  placeholder: z.string().optional(),
})).min(1).max(10);

const plain = (content: string) => ({ tag: "plain_text", content });
const div = (content: string) => ({ tag: "div", text: plain(content) });

export function questionPrompt(request: Request): Prompt | null {
  if (request.kind !== "question" || request.actions?.length || request.input?.isSecret) return null;
  const parsed = questionsSchema.safeParse(request.input?.questions);
  if (!parsed.success) return null;
  const questions = parsed.data;
  if (new Set(questions.map(q => q.question)).size !== questions.length) return null;

  const fields = new Set<string>();
  const elements: object[] = [];
  for (const [i, q] of questions.entries()) {
    if (i) elements.push({ tag: "hr" });
    const kind = !q.options.length ? "填写" : q.multiSelect ? "可多选" : "单选";
    elements.push(div(`${i + 1}. ${q.question}（${kind}${q.allowEmpty ? "，可留空" : ""}）`));
    for (const [j, option] of q.options.entries()) {
      const name = `q${i}_${j}`;
      fields.add(name);
      elements.push({
        tag: "checker", name, checked: false, checked_style: { show_strikethrough: false },
        text: plain(option.description ? `${option.label} · ${option.description}` : option.label),
      });
    }
    if (!q.options.length || (q.allowOther ?? q.isOther ?? true)) {
      const name = `other${i}`;
      fields.add(name);
      const hint = !q.options.length ? "请输入答案" : q.multiSelect ? "可补充自定义答案" : "填写后以此答案为准";
      elements.push({ tag: "input", name, width: "fill", label: plain(q.options.length ? "其他" : "回答"),
        placeholder: plain(q.placeholder?.slice(0, 100) || hint), max_length: 1000 });
    }
  }
  elements.push({ tag: "button", name: "submit", type: "primary_filled", width: "fill",
    text: plain("提交回答"), form_action_type: "submit" });
  const card = {
    schema: "2.0", header: { template: "blue", title: plain("待回答 · 5 分钟内有效") },
    body: { elements: [
      { tag: "form", name: "questions", elements },
      { tag: "button", text: plain(questions.length === 1 ? "跳过" : "跳过本组"), width: "fill",
        behaviors: [{ type: "callback", value: { choice: "skip" } }] },
    ] },
  };
  if (elements.length > 48 || Buffer.byteLength(JSON.stringify(card)) > 28_000) return null;

  return {
    card,
    read(action) {
      const skip = action.value?.choice === "skip";
      if (skip && !questions.every(q => q.allowEmpty && !q.options.length)) {
        return { response: { behavior: "deny", message: "Dismissed by user" }, receipt: "已跳过" };
      }
      if (!skip && (action.value?.choice != null || (action.name && action.name !== "submit"))) {
        return "请从原卡片提交回答。";
      }
      // Paseo dismisses a group of optional text fields by returning empty answers.
      const values = skip ? {} : action.form_value;
      if (!values || typeof values !== "object" || Array.isArray(values) ||
          Object.keys(values).some(key => !fields.has(key))) return "请从原卡片提交回答。";
      const answers = new Map<string, string>();
      for (const [i, q] of questions.entries()) {
        const labels: string[] = [];
        for (const [j, option] of q.options.entries()) {
          const selected = values[`q${i}_${j}`];
          if (selected === true || selected === "true") labels.push(option.label);
          else if (selected != null && selected !== false && selected !== "false") return "无法识别选项，请重新选择。";
        }
        const raw = values[`other${i}`] ?? "";
        if (typeof raw !== "string" || raw.length > 1000) return "请检查填写的内容。";
        const custom = raw.trim();
        if (!q.multiSelect && !custom && labels.length > 1) return `第 ${i + 1} 题只能选一项。`;
        if (custom && !q.multiSelect) labels.length = 0;
        if (custom) labels.push(custom);
        if (!labels.length && !q.allowEmpty) return `请先完成第 ${i + 1} 题。`;
        // Match Paseo's question form. Providers look up either header or full question text.
        const answer = labels.join(", ");
        answers.set(q.header, answer);
        answers.set(q.question, answer);
      }
      return {
        response: { behavior: "allow", updatedInput: { ...request.input, answers: Object.fromEntries(answers) } },
        receipt: skip ? "已跳过" : "回答已提交",
      };
    },
  };
}
