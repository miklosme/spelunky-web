import type { Expr, Stmt } from "./ast.ts";

/** The names a piece of code uses, by how it uses them. */
export interface Names {
  /** Functions and scripts called. */
  called: Set<string>;
  /** Variables and constants whose value is read. */
  read: Set<string>;
  /** Variables given a value with `=`, or declared with `var` or `globalvar`. */
  assigned: Set<string>;
}

/** Collects the names used in `code`, adding to `into` if given. */
export function collectNames(code: Stmt[], into: Names = { called: new Set(), read: new Set(), assigned: new Set() }): Names {
  const expr = (e: Expr | null): void => {
    if (!e) return;
    switch (e.t) {
      case "name": into.read.add(e.name); break;
      case "dot": expr(e.obj); into.read.add(e.name); break;
      case "index": expr(e.target); expr(e.i); expr(e.j); break;
      case "call": into.called.add(e.name); e.args.forEach(expr); break;
      case "unary": expr(e.e); break;
      case "binary": expr(e.l); expr(e.r); break;
    }
  };
  /** The variable an assignment writes; everything else in the target is only read. */
  const target = (t: Expr, plain: boolean): void => {
    if (t.t === "index") {
      expr(t.i);
      expr(t.j);
      target(t.target, plain);
    } else if (t.t === "dot") {
      expr(t.obj);
      (plain ? into.assigned : into.read).add(t.name);
    } else if (t.t === "name") {
      (plain ? into.assigned : into.read).add(t.name);
    }
  };
  const stmt = (s: Stmt | null): void => {
    if (!s) return;
    switch (s.t) {
      case "block": s.body.forEach(stmt); break;
      // A compound assignment (`+=`) reads the variable first, so it does not count as setting it.
      case "assign": target(s.target, s.op === "="); expr(s.value); break;
      case "call": expr(s.e); break;
      case "if": expr(s.cond); stmt(s.then); stmt(s.else); break;
      case "repeat": expr(s.count); stmt(s.body); break;
      case "while": expr(s.cond); stmt(s.body); break;
      case "do": stmt(s.body); expr(s.until); break;
      case "for": stmt(s.init); expr(s.cond); stmt(s.step); stmt(s.body); break;
      case "with": expr(s.target); stmt(s.body); break;
      case "switch": expr(s.value); s.cases.forEach((c) => expr(c.value)); s.body.forEach(stmt); break;
      case "var": case "globalvar": s.names.forEach((n) => into.assigned.add(n)); break;
      case "return": expr(s.value); break;
    }
  };
  code.forEach(stmt);
  return into;
}
