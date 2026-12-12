import { GmlSyntaxError } from "./ast.ts";

export type Token =
  | { k: "num"; v: number; line: number }
  | { k: "str"; v: string; line: number }
  | { k: "id"; v: string; line: number }
  | { k: "op"; v: string; line: number }
  | { k: "eof"; v: ""; line: number };

/** Word operators and the Pascal-style spellings GML accepts, mapped to their symbol form. */
const WORDS: Record<string, string> = {
  and: "&&",
  or: "||",
  xor: "^^",
  not: "!",
  div: "div",
  mod: "mod",
  begin: "{",
  end: "}",
  then: "then",
};

const SYMBOLS = [
  "<<", ">>", "<=", ">=", "==", "!=", "<>", ":=", "&&", "||", "^^",
  "+=", "-=", "*=", "/=", "|=", "&=", "^=",
  "+", "-", "*", "/", "(", ")", "[", "]", "{", "}", ",", ";", ".", ":", "=", "<", ">", "!", "~", "&", "|", "^",
];

const isDigit = (c: string) => c >= "0" && c <= "9";
const isIdStart = (c: string) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_";
const isHex = (c: string) => isDigit(c) || (c >= "a" && c <= "f") || (c >= "A" && c <= "F");

export function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  let line = 1;
  const n = src.length;
  while (i < n) {
    const c = src[i]!;
    if (c === "\n") {
      line++;
      i++;
    } else if (c <= " " || c === " ") {
      i++;
    } else if (c === "/" && src[i + 1] === "/") {
      while (i < n && src[i] !== "\n") i++;
    } else if (c === "/" && src[i + 1] === "*") {
      // An unterminated block comment runs to the end of the code, as in the original compiler.
      const end = src.indexOf("*/", i + 2);
      const stop = end < 0 ? n : end + 2;
      for (; i < stop; i++) if (src[i] === "\n") line++;
    } else if (c === '"' || c === "'") {
      // Strings have no escape sequences and may span lines.
      const end = src.indexOf(c, i + 1);
      if (end < 0) throw new GmlSyntaxError("Unterminated string", line);
      const v = src.slice(i + 1, end);
      out.push({ k: "str", v, line });
      for (const ch of v) if (ch === "\n") line++;
      i = end + 1;
    } else if (isDigit(c) || (c === "." && isDigit(src[i + 1] ?? ""))) {
      let j = i;
      while (j < n && isDigit(src[j]!)) j++;
      if (src[j] === ".") {
        j++;
        while (j < n && isDigit(src[j]!)) j++;
      }
      out.push({ k: "num", v: Number(src.slice(i, j).replace(/\.$/, "")), line });
      i = j;
    } else if (c === "$") {
      let j = i + 1;
      while (j < n && isHex(src[j]!)) j++;
      out.push({ k: "num", v: j === i + 1 ? 0 : parseInt(src.slice(i + 1, j), 16), line });
      i = j;
    } else if (isIdStart(c)) {
      let j = i + 1;
      while (j < n && (isIdStart(src[j]!) || isDigit(src[j]!))) j++;
      const word = src.slice(i, j);
      const op = Object.hasOwn(WORDS, word) ? WORDS[word] : undefined;
      out.push(op ? { k: "op", v: op, line } : { k: "id", v: word, line });
      i = j;
    } else {
      const sym = SYMBOLS.find((s) => src.startsWith(s, i));
      if (!sym) throw new GmlSyntaxError(`Unexpected character ${JSON.stringify(c)}`, line);
      out.push({ k: "op", v: sym === "<>" ? "!=" : sym === ":=" ? "=" : sym, line });
      i += sym.length;
    }
  }
  out.push({ k: "eof", v: "", line });
  return out;
}
