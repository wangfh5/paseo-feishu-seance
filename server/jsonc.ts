import { parse, printParseErrorCode, type ParseError } from "jsonc-parser";

// The parser recovers from syntax errors. Never use its partial result for access controls.
export function parseConfigText(text: string): unknown {
  const errors: ParseError[] = [];
  const value = parse(text, errors, { allowTrailingComma: true });
  if (errors.length) {
    const { offset, error } = errors[0];
    const lines = text.slice(0, offset).split(/\r\n|\r|\n/);
    throw new SyntaxError(`${printParseErrorCode(error)} at line ${lines.length} column ${lines.at(-1)!.length + 1}`);
  }
  return value;
}
