/** Syntax tree for Game Maker 6/7 GML. `line` is the 1-based source line, kept for error messages. */

export type Expr =
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "name"; name: string; line: number }
  | { t: "dot"; obj: Expr; name: string; line: number }
  | { t: "index"; target: Extract<Expr, { t: "name" | "dot" }>; i: Expr; j: Expr | null; line: number }
  | { t: "call"; name: string; args: Expr[]; line: number }
  | { t: "unary"; op: "!" | "-" | "+" | "~"; e: Expr }
  | { t: "binary"; op: BinaryOp; l: Expr; r: Expr; line: number };

export type BinaryOp =
  | "&&" | "||" | "^^"
  | "<" | "<=" | "==" | "!=" | ">" | ">="
  | "|" | "&" | "^"
  | "<<" | ">>"
  | "+" | "-"
  | "*" | "/" | "div" | "mod";

export type AssignOp = "=" | "+=" | "-=" | "*=" | "/=" | "|=" | "&=" | "^=";

/** Something that can be assigned to: `a`, `a.b`, `a[i]`, `a.b[i, j]`. */
export type Target = Extract<Expr, { t: "name" | "dot" | "index" }>;

export type Stmt =
  | { t: "block"; body: Stmt[] }
  | { t: "assign"; op: AssignOp; target: Target; value: Expr; line: number }
  | { t: "call"; e: Extract<Expr, { t: "call" }> }
  | { t: "if"; cond: Expr; then: Stmt; else: Stmt | null }
  | { t: "repeat"; count: Expr; body: Stmt }
  | { t: "while"; cond: Expr; body: Stmt }
  | { t: "do"; body: Stmt; until: Expr }
  | { t: "for"; init: Stmt; cond: Expr; step: Stmt; body: Stmt }
  | { t: "with"; target: Expr; body: Stmt; line: number }
  | { t: "switch"; value: Expr; cases: { value: Expr | null; at: number }[]; body: Stmt[] }
  | { t: "var"; names: string[] }
  | { t: "globalvar"; names: string[] }
  | { t: "break" }
  | { t: "continue" }
  | { t: "exit" }
  | { t: "return"; value: Expr | null };

export class GmlSyntaxError extends Error {
  constructor(message: string, readonly line: number) {
    super(`${message} (line ${line})`);
    this.name = "GmlSyntaxError";
  }
}
