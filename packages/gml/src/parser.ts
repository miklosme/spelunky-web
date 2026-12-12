import { GmlSyntaxError, type AssignOp, type BinaryOp, type Expr, type Stmt, type Target } from "./ast.ts";
import { tokenize, type Token } from "./lexer.ts";

/**
 * Binary operator precedence of the GM 6/7/8 compiler. `and`, `or` and `xor` share the lowest
 * level, so `a or b and c` groups as `(a or b) and c`.
 */
const PRECEDENCE: Record<string, number> = {
  "&&": 0, "||": 0, "^^": 0,
  "<": 1, "<=": 1, "==": 1, "=": 1, "!=": 1, ">": 1, ">=": 1,
  "|": 2, "&": 2, "^": 2,
  "<<": 3, ">>": 3,
  "+": 4, "-": 4,
  "*": 5, "/": 5, div: 5, mod: 5,
};

const ASSIGN_OPS = new Set(["=", "+=", "-=", "*=", "/=", "|=", "&=", "^="]);

class Parser {
  private pos = 0;
  constructor(private readonly tokens: Token[]) {}

  private get tok(): Token {
    return this.tokens[this.pos]!;
  }
  private isOp(v: string): boolean {
    return this.tok.k === "op" && this.tok.v === v;
  }
  private isWord(v: string): boolean {
    return this.tok.k === "id" && this.tok.v === v;
  }
  private accept(v: string): boolean {
    if (!this.isOp(v)) return false;
    this.pos++;
    return true;
  }
  private expect(v: string): void {
    if (!this.accept(v)) this.fail(`Expected "${v}"`);
  }
  private fail(message: string): never {
    const t = this.tok;
    const got = t.k === "eof" ? "end of code" : JSON.stringify(t.v);
    throw new GmlSyntaxError(`${message}, got ${got}`, t.line);
  }

  program(): Stmt[] {
    const body: Stmt[] = [];
    while (this.tok.k !== "eof") {
      const s = this.statement();
      if (s) body.push(s);
    }
    return body;
  }

  /** Parses one statement. Returns null for an empty statement (a lone `;`). */
  private statement(): Stmt | null {
    const t = this.tok;
    if (t.k === "op") {
      if (t.v === ";") {
        this.pos++;
        return null;
      }
      if (t.v === "{") {
        this.pos++;
        const body: Stmt[] = [];
        while (!this.isOp("}")) {
          if (this.tok.k === "eof") this.fail('Expected "}"');
          const s = this.statement();
          if (s) body.push(s);
        }
        this.pos++;
        return { t: "block", body };
      }
    }
    if (t.k === "id") {
      switch (t.v) {
        case "var":
        case "globalvar": {
          this.pos++;
          const names: string[] = [];
          while (this.tok.k === "id") {
            names.push(this.tok.v);
            this.pos++;
            if (!this.accept(",")) break;
          }
          this.accept(";");
          return { t: t.v, names };
        }
        case "if": {
          this.pos++;
          const cond = this.expression();
          this.accept("then");
          const then = this.body();
          // A `;` may sit between the branch and its `else`.
          const save = this.pos;
          while (this.accept(";"));
          if (this.isWord("else")) {
            this.pos++;
            return { t: "if", cond, then, else: this.body() };
          }
          this.pos = save;
          return { t: "if", cond, then, else: null };
        }
        case "repeat":
          this.pos++;
          return { t: "repeat", count: this.expression(), body: this.body() };
        case "while": {
          this.pos++;
          const cond = this.expression();
          if (this.isWord("do")) this.pos++;
          return { t: "while", cond, body: this.body() };
        }
        case "do": {
          this.pos++;
          const body = this.body();
          while (this.accept(";"));
          if (!this.isWord("until")) this.fail('Expected "until"');
          this.pos++;
          return { t: "do", body, until: this.expression() };
        }
        case "for": {
          this.pos++;
          this.expect("(");
          const init = this.body();
          this.accept(";");
          const cond = this.expression();
          this.accept(";");
          const step = this.body();
          this.accept(";");
          this.expect(")");
          return { t: "for", init, cond, step, body: this.body() };
        }
        case "with": {
          this.pos++;
          const target = this.expression();
          if (this.isWord("do")) this.pos++;
          return { t: "with", target, body: this.body(), line: t.line };
        }
        case "switch":
          this.pos++;
          return this.switchStatement();
        case "break":
        case "continue":
        case "exit":
          this.pos++;
          return { t: t.v };
        case "return": {
          this.pos++;
          const k = this.tok;
          const none = k.k === "eof" || (k.k === "op" && (k.v === ";" || k.v === "}"));
          return { t: "return", value: none ? null : this.expression() };
        }
      }
    }
    // What remains is an assignment or a call used as a statement.
    const e = this.postfix(this.primary());
    if (this.tok.k === "op" && ASSIGN_OPS.has(this.tok.v)) {
      if (e.t !== "name" && e.t !== "dot" && e.t !== "index") this.fail("Cannot assign to this expression");
      const op = this.tok.v as AssignOp;
      this.pos++;
      return { t: "assign", op, target: e as Target, value: this.expression(), line: t.line };
    }
    if (e.t === "call") return { t: "call", e };
    this.fail("Expected an assignment or a call");
  }

  /** A statement used as a loop or branch body; an empty statement becomes an empty block. */
  private body(): Stmt {
    return this.statement() ?? { t: "block", body: [] };
  }

  private switchStatement(): Stmt {
    const value = this.expression();
    this.expect("{");
    const cases: { value: Expr | null; at: number }[] = [];
    const body: Stmt[] = [];
    while (!this.isOp("}")) {
      if (this.tok.k === "eof") this.fail('Expected "}"');
      if (this.isWord("case")) {
        this.pos++;
        cases.push({ value: this.expression(), at: body.length });
        this.expect(":");
      } else if (this.isWord("default")) {
        this.pos++;
        cases.push({ value: null, at: body.length });
        this.expect(":");
      } else {
        const s = this.statement();
        if (s) body.push(s);
      }
    }
    this.pos++;
    return { t: "switch", value, cases, body };
  }

  expression(minPrec = 0): Expr {
    let left = this.unary();
    for (;;) {
      const t = this.tok;
      if (t.k !== "op") break;
      const prec = PRECEDENCE[t.v];
      if (prec === undefined || prec < minPrec) break;
      this.pos++;
      const right = this.expression(prec + 1);
      left = { t: "binary", op: (t.v === "=" ? "==" : t.v) as BinaryOp, l: left, r: right, line: t.line };
    }
    return left;
  }

  /** A prefix operator applies to the operand directly after it, before any binary operator. */
  private unary(): Expr {
    const t = this.tok;
    if (t.k === "op" && (t.v === "!" || t.v === "-" || t.v === "+" || t.v === "~")) {
      this.pos++;
      return { t: "unary", op: t.v, e: this.unary() };
    }
    return this.postfix(this.primary());
  }

  private primary(): Expr {
    const t = this.tok;
    this.pos++;
    if (t.k === "num") return { t: "num", v: t.v };
    if (t.k === "str") return { t: "str", v: t.v };
    if (t.k === "id") {
      if (this.accept("(")) {
        const args: Expr[] = [];
        if (!this.accept(")")) {
          // A trailing comma (`f(a, b,)`) is accepted by the original compiler and adds no argument.
          do {
            if (this.isOp(")")) break;
            args.push(this.expression());
          } while (this.accept(","));
          this.expect(")");
        }
        return { t: "call", name: t.v, args, line: t.line };
      }
      return { t: "name", name: t.v, line: t.line };
    }
    if (t.k === "op" && t.v === "(") {
      const e = this.expression();
      this.expect(")");
      return e;
    }
    this.pos--;
    this.fail("Expected an expression");
  }

  private postfix(e: Expr): Expr {
    for (;;) {
      const t = this.tok;
      if (this.accept(".")) {
        const name = this.tok;
        if (name.k !== "id") this.fail("Expected a variable name after \".\"");
        this.pos++;
        e = { t: "dot", obj: e, name: name.v, line: t.line };
      } else if (this.isOp("[")) {
        if (e.t !== "name" && e.t !== "dot") this.fail("Only variables can be indexed");
        this.pos++;
        const i = this.expression();
        const j = this.accept(",") ? this.expression() : null;
        this.expect("]");
        e = { t: "index", target: e, i, j, line: t.line };
      } else {
        return e;
      }
    }
  }

  end(): void {
    if (this.tok.k !== "eof") this.fail("Unexpected token");
  }
}

/** Parses a piece of GML code: a script, an event's code action, or room creation code. */
export function parse(src: string): Stmt[] {
  return new Parser(tokenize(src)).program();
}

/** Parses a single GML expression, as used in drag-and-drop action arguments. */
export function parseExpression(src: string): Expr {
  const p = new Parser(tokenize(src));
  const e = p.expression();
  p.end();
  return e;
}
