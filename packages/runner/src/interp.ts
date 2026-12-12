import { parse, parseExpression, type AssignOp, type BinaryOp, type Expr, type Stmt } from "@cactusquid/gml";
import { GM_BUILTIN_FUNCTIONS } from "./builtins/known-functions.ts";
import { GM_BUILTIN_INST_VARS, GM_BUILTIN_VARS } from "./builtins/known-vars.ts";
import type { Game } from "./game.ts";
import type { Instance } from "./instance.ts";
import { GmlError, gmRound, NotImplemented, truthy, type Slot, type Value } from "./values.ts";

/** Game Maker's real comparison tolerance (OpenGMK math.rs:256, gml/value.rs:52-75). */
export const CMP_EPSILON = 1e-13;

/** A parsed and linked piece of GML: a script, a code action, or room creation code. */
export interface Code {
  name: string;
  body: Stmt[];
}

/** State of one script or event invocation: its `var` locals, arguments and return value. */
export interface Ctx {
  locals: Record<string, Slot>;
  args: Value[];
  ret: Value;
}

/** Where code runs: the current instance, `other`, and the invocation it belongs to. */
export interface Frame {
  self: Instance;
  other: Instance;
  ctx: Ctx;
}

export type Builtin = (g: Game, f: Frame, a: Value[]) => Value | void;

/** A built-in instance variable. `idx` is the array index, or -1 when the code used none. */
export interface InstVar {
  get(i: Instance, g: Game, idx: number): Value;
  set?(i: Instance, v: Value, g: Game, idx: number): void;
}

/** A built-in global variable such as `room` or `score`. */
export interface GlobalVar {
  get(g: Game, f: Frame, idx: number): Value;
  set?(g: Game, v: Value, f: Frame, idx: number): void;
}

/** Special values usable before a dot or in `with`. */
export const SELF = -1, OTHER = -2, ALL = -3, NOONE = -4, GLOBAL = -5, LOCAL = -7;

/** How a statement ended. Anything but NORMAL unwinds to the construct that handles it. */
const NORMAL = 0, BREAK = 1, CONTINUE = 2, EXIT = 3, RETURN = 4;

/** What a variable name was resolved to when its code was linked. */
type Ref =
  | { k: "local" }
  | { k: "const"; v: Value }
  | { k: "gvar"; d: GlobalVar }
  | { k: "ivar"; d: InstVar }
  | { k: "unimpl" }
  | { k: "field" };
type CallRef = { fn: Builtin } | { script: number } | null;

type NameLike = Extract<Expr, { t: "name" | "dot" }>;
const refOf = (e: NameLike): Ref => (e as NameLike & { r: Ref }).r;

const MAX_ARRAY = 32000;
/** Loop iterations allowed in one event before the runner assumes the game has hung. */
const LOOP_BUDGET = 50_000_000;

export class Interp {
  private codeCache = new Map<string, Code>();
  private exprCache = new Map<string, Expr>();
  private budget = LOOP_BUDGET;

  constructor(private readonly g: Game) {}

  /** Parses and links code. Results are cached by source text. */
  compile(src: string, name: string): Code {
    let code = this.codeCache.get(src);
    if (!code) {
      let body: Stmt[];
      try {
        body = parse(src);
      } catch (e) {
        throw new GmlError(`${(e as Error).message} in ${name}`);
      }
      const locals = new Set<string>();
      collectLocals(body, locals);
      for (const s of body) this.linkStmt(s, locals);
      code = { name, body };
      this.codeCache.set(src, code);
    }
    return code;
  }

  /** Parses and links one expression, as used in drag-and-drop action arguments. */
  compileExpr(src: string): Expr {
    let e = this.exprCache.get(src);
    if (!e) {
      e = parseExpression(src);
      this.linkExpr(e, new Set());
      this.exprCache.set(src, e);
    }
    return e;
  }

  /** Runs code as a new invocation and returns what it `return`ed (0 if nothing). */
  run(code: Code, self: Instance, other: Instance, args: Value[] = []): Value {
    const f: Frame = { self, other, ctx: { locals: Object.create(null), args, ret: 0 } };
    try {
      for (const s of code.body) if (this.exec(s, f) !== NORMAL) break;
    } catch (e) {
      if (e instanceof GmlError && !e.message.includes("\n  in ")) e.message += `\n  in ${code.name}`;
      throw e;
    }
    return f.ctx.ret;
  }

  /** Resets the hang guard; called once per top-level event. */
  resetBudget(): void {
    this.budget = LOOP_BUDGET;
  }

  // ---- linking -------------------------------------------------------------------------------

  private linkStmt(s: Stmt, locals: Set<string>): void {
    switch (s.t) {
      case "block":
        for (const c of s.body) this.linkStmt(c, locals);
        break;
      case "assign":
        this.linkExpr(s.target, locals);
        this.linkExpr(s.value, locals);
        break;
      case "call":
        this.linkExpr(s.e, locals);
        break;
      case "if":
        this.linkExpr(s.cond, locals);
        this.linkStmt(s.then, locals);
        if (s.else) this.linkStmt(s.else, locals);
        break;
      case "repeat":
        this.linkExpr(s.count, locals);
        this.linkStmt(s.body, locals);
        break;
      case "while":
        this.linkExpr(s.cond, locals);
        this.linkStmt(s.body, locals);
        break;
      case "do":
        this.linkStmt(s.body, locals);
        this.linkExpr(s.until, locals);
        break;
      case "for":
        this.linkStmt(s.init, locals);
        this.linkExpr(s.cond, locals);
        this.linkStmt(s.step, locals);
        this.linkStmt(s.body, locals);
        break;
      case "with":
        this.linkExpr(s.target, locals);
        this.linkStmt(s.body, locals);
        break;
      case "switch":
        this.linkExpr(s.value, locals);
        for (const c of s.cases) if (c.value) this.linkExpr(c.value, locals);
        for (const c of s.body) this.linkStmt(c, locals);
        break;
      case "return":
        if (s.value) this.linkExpr(s.value, locals);
        break;
    }
  }

  private linkExpr(e: Expr, locals: Set<string>): void {
    switch (e.t) {
      case "name":
        (e as { r?: Ref }).r = this.resolveName(e.name, locals);
        break;
      case "dot": {
        this.linkExpr(e.obj, locals);
        const d = this.g.instVars[e.name];
        (e as { r?: Ref }).r = d ? { k: "ivar", d } : GM_BUILTIN_INST_VARS.has(e.name) ? { k: "unimpl" } : { k: "field" };
        break;
      }
      case "index":
        this.linkExpr(e.target, locals);
        this.linkExpr(e.i, locals);
        if (e.j) this.linkExpr(e.j, locals);
        break;
      case "call": {
        for (const a of e.args) this.linkExpr(a, locals);
        const script = this.g.scriptIndex.get(e.name);
        const fn = this.g.functions[e.name];
        (e as { r?: CallRef }).r = script !== undefined ? { script } : fn ? { fn } : null;
        break;
      }
      case "unary":
        this.linkExpr(e.e, locals);
        break;
      case "binary":
        this.linkExpr(e.l, locals);
        this.linkExpr(e.r, locals);
        break;
    }
  }

  /** Name lookup order: `var` locals, constants and resource names, built-in variables, then the game's own. */
  private resolveName(name: string, locals: Set<string>): Ref {
    if (locals.has(name)) return { k: "local" };
    const c = this.g.constants.get(name);
    if (c !== undefined) return { k: "const", v: c };
    const gv = this.g.globalVars[name];
    if (gv) return { k: "gvar", d: gv };
    const iv = this.g.instVars[name];
    if (iv) return { k: "ivar", d: iv };
    if (GM_BUILTIN_VARS.has(name)) return { k: "unimpl" };
    return { k: "field" };
  }

  // ---- statements ----------------------------------------------------------------------------

  private exec(s: Stmt, f: Frame): number {
    switch (s.t) {
      case "block": {
        for (const c of s.body) {
          const r = this.exec(c, f);
          if (r !== NORMAL) return r;
        }
        return NORMAL;
      }
      case "assign": {
        const idx = s.target.t === "index" ? this.index(s.target, f) : -1;
        const target = s.target.t === "index" ? s.target.target : s.target;
        this.assign(target, idx, s.op, this.eval(s.value, f), f, s.line);
        return NORMAL;
      }
      case "call":
        this.eval(s.e, f);
        return NORMAL;
      case "if":
        if (truthy(this.eval(s.cond, f))) return this.exec(s.then, f);
        return s.else ? this.exec(s.else, f) : NORMAL;
      case "repeat": {
        const n = gmRound(this.num(this.eval(s.count, f), "repeat count"));
        for (let i = 0; i < n; i++) {
          this.tick();
          const r = this.exec(s.body, f);
          if (r === BREAK) break;
          if (r === EXIT || r === RETURN) return r;
        }
        return NORMAL;
      }
      case "while": {
        while (truthy(this.eval(s.cond, f))) {
          this.tick();
          const r = this.exec(s.body, f);
          if (r === BREAK) break;
          if (r === EXIT || r === RETURN) return r;
        }
        return NORMAL;
      }
      case "do": {
        do {
          this.tick();
          const r = this.exec(s.body, f);
          if (r === BREAK) break;
          if (r === EXIT || r === RETURN) return r;
        } while (!truthy(this.eval(s.until, f)));
        return NORMAL;
      }
      case "for": {
        this.exec(s.init, f);
        while (truthy(this.eval(s.cond, f))) {
          this.tick();
          const r = this.exec(s.body, f);
          if (r === BREAK) break;
          if (r === EXIT || r === RETURN) return r;
          this.exec(s.step, f);
        }
        return NORMAL;
      }
      case "with": {
        const t = this.num(this.eval(s.target, f), "an instance or object");
        // Inside the body the code runs as each matching instance, with `other` the instance outside.
        for (const inst of this.g.targets(t, f)) {
          if (!inst.exists && t !== SELF && t !== OTHER) continue;
          this.tick();
          const r = this.exec(s.body, { self: inst, other: f.self, ctx: f.ctx });
          if (r === BREAK) break;
          if (r === EXIT || r === RETURN) return r;
        }
        return NORMAL;
      }
      case "switch": {
        const v = this.eval(s.value, f);
        let at = -1;
        for (const c of s.cases) {
          if (c.value && this.eval(c.value, f) === v) {
            at = c.at;
            break;
          }
        }
        if (at < 0) at = s.cases.find((c) => !c.value)?.at ?? -1;
        if (at < 0) return NORMAL;
        for (let i = at; i < s.body.length; i++) {
          const r = this.exec(s.body[i]!, f);
          if (r === BREAK) break;
          if (r !== NORMAL) return r;
        }
        return NORMAL;
      }
      case "var":
        // The names were made local when the code was linked; a declared local has no value yet.
        return NORMAL;
      case "globalvar":
        for (const n of s.names) this.g.globalNames.add(n);
        return NORMAL;
      case "break":
        return BREAK;
      case "continue":
        return CONTINUE;
      case "exit":
        return EXIT;
      case "return":
        if (s.value) f.ctx.ret = this.eval(s.value, f);
        return RETURN;
    }
  }

  private tick(): void {
    if (--this.budget < 0) throw new GmlError("The game code looped 50 million times in one event; assuming it hung");
  }

  // ---- expressions ---------------------------------------------------------------------------

  eval(e: Expr, f: Frame): Value {
    switch (e.t) {
      case "num":
      case "str":
        return e.v;
      case "name":
      case "dot":
        return this.read(e, -1, f);
      case "index":
        return this.read(e.target, this.index(e, f), f);
      case "call": {
        const args = new Array<Value>(e.args.length);
        for (let i = 0; i < args.length; i++) args[i] = this.eval(e.args[i]!, f);
        const r = (e as { r?: CallRef }).r;
        if (!r) {
          if (GM_BUILTIN_FUNCTIONS.has(e.name)) {
            throw new NotImplemented(`Built-in function: ${e.name} (line ${e.line})`);
          }
          throw new GmlError(`Unknown function or script: ${e.name} (line ${e.line})`);
        }
        if ("fn" in r) return r.fn(this.g, f, args) ?? 0;
        return this.g.callScript(r.script, f, args);
      }
      case "unary": {
        const v = this.eval(e.e, f);
        switch (e.op) {
          case "!":
            return truthy(v) ? 0 : 1;
          case "-":
            return -this.num(v, "a real after -");
          case "+":
            return v;
          case "~":
            return ~gmRound(this.num(v, "a real after ~"));
        }
      }
      case "binary":
        // Both sides are always evaluated: Game Maker 6/7 has no short-circuit `and`/`or`.
        return this.binary(e.op, this.eval(e.l, f), this.eval(e.r, f), e.line);
    }
  }

  private num(v: Value, what: string): number {
    if (typeof v !== "number") throw new GmlError(`Expected ${what}, got the string ${JSON.stringify(v)}`);
    return v;
  }

  private binary(op: BinaryOp, a: Value, b: Value, line: number): Value {
    if (typeof a === "number" && typeof b === "number") {
      switch (op) {
        case "+": return a + b;
        case "-": return a - b;
        case "*": return a * b;
        case "/":
          if (b === 0) throw new GmlError(`Division by 0 (line ${line})`);
          return a / b;
        case "div":
          if (b === 0) throw new GmlError(`Division by 0 (line ${line})`);
          return Math.trunc(a / b);
        case "mod":
          if (b === 0) throw new GmlError(`Division by 0 (line ${line})`);
          return a % b;
        case "==": return Math.abs(a - b) < CMP_EPSILON ? 1 : 0;
        case "!=": return Math.abs(a - b) >= CMP_EPSILON ? 1 : 0;
        case "<": return a - b <= -CMP_EPSILON ? 1 : 0;
        case "<=": return a - b < CMP_EPSILON ? 1 : 0;
        case ">": return a - b >= CMP_EPSILON ? 1 : 0;
        case ">=": return a - b > -CMP_EPSILON ? 1 : 0;
        case "&&": return a >= 0.5 && b >= 0.5 ? 1 : 0;
        case "||": return a >= 0.5 || b >= 0.5 ? 1 : 0;
        case "^^": return a >= 0.5 !== b >= 0.5 ? 1 : 0;
        case "|": return gmRound(a) | gmRound(b);
        case "&": return gmRound(a) & gmRound(b);
        case "^": return gmRound(a) ^ gmRound(b);
        case "<<": return gmRound(a) << gmRound(b);
        case ">>": return gmRound(a) >> gmRound(b);
      }
    }
    if (typeof a === "string" && typeof b === "string") {
      switch (op) {
        case "+": return a + b;
        case "==": return a === b ? 1 : 0;
        case "!=": return a !== b ? 1 : 0;
        case "<": return a < b ? 1 : 0;
        case "<=": return a <= b ? 1 : 0;
        case ">": return a > b ? 1 : 0;
        case ">=": return a >= b ? 1 : 0;
      }
    }
    // A real never equals a string; every other mix is an error in the original too.
    if (op === "==") return 0;
    if (op === "!=") return 1;
    throw new GmlError(`Wrong type of arguments to ${op}: ${JSON.stringify(a)} and ${JSON.stringify(b)} (line ${line})`);
  }

  /** Evaluates `a[i]` or `a[i, j]` to a flat index. */
  private index(e: Extract<Expr, { t: "index" }>, f: Frame): number {
    const i = gmRound(this.num(this.eval(e.i, f), "an array index"));
    if (i < 0 || i >= MAX_ARRAY) throw new GmlError(`Array index ${i} out of bounds (line ${e.line})`);
    if (!e.j) return i;
    const j = gmRound(this.num(this.eval(e.j, f), "an array index"));
    if (j < 0 || j >= MAX_ARRAY) throw new GmlError(`Array index ${j} out of bounds (line ${e.line})`);
    return i * MAX_ARRAY + j;
  }

  // ---- variables -----------------------------------------------------------------------------

  private read(e: NameLike, idx: number, f: Frame): Value {
    const r = refOf(e);
    const zeroUninit = !!this.g.pack.settings.zeroUninitializedVars;
    if (e.t === "name") {
      switch (r.k) {
        case "local":
          return readSlot(f.ctx.locals, e.name, idx, e.line, zeroUninit);
        case "const":
          return r.v;
        case "gvar":
          return r.d.get(this.g, f, idx);
        case "ivar":
          return r.d.get(f.self, this.g, idx);
        case "unimpl":
          throw new NotImplemented(`Built-in variable: ${e.name} (line ${e.line})`);
        case "field":
          if (this.g.globalNames.has(e.name)) return readSlot(this.g.globals, e.name, idx, e.line, zeroUninit);
          return readSlot(f.self.vars, e.name, idx, e.line, zeroUninit);
      }
    }
    const t = this.num(this.eval(e.obj, f), "an instance or object before the dot");
    if (t === GLOBAL) return readSlot(this.g.globals, e.name, idx, e.line, zeroUninit);
    if (t === LOCAL) return readSlot(f.ctx.locals, e.name, idx, e.line, zeroUninit);
    const inst = this.g.target(t, f);
    if (!inst) {
      if (zeroUninit) return 0;
      throw new GmlError(`Unknown variable ${e.name}: no instance of ${this.g.describeTarget(t)} exists (line ${e.line})`);
    }
    if (r.k === "unimpl") throw new NotImplemented(`Built-in variable: ${e.name} (line ${e.line})`);
    return r.k === "ivar" ? r.d.get(inst, this.g, idx) : readSlot(inst.vars, e.name, idx, e.line, zeroUninit);
  }

  private assign(e: NameLike, idx: number, op: AssignOp, v: Value, f: Frame, line: number): void {
    const r = refOf(e);
    if (e.t === "name") {
      switch (r.k) {
        case "local":
          return this.store(f.ctx.locals, e.name, idx, op, v, line);
        case "const":
          throw new GmlError(`Cannot assign to the constant ${e.name} (line ${line})`);
        case "gvar":
          if (!r.d.set) throw new GmlError(`Cannot assign to the variable ${e.name} (line ${line})`);
          return r.d.set(this.g, op === "=" ? v : this.compound(op, r.d.get(this.g, f, idx), v, line), f, idx);
        case "ivar":
          return this.storeInst(f.self, e.name, r.d, idx, op, v, line);
        case "unimpl":
          throw new NotImplemented(`Built-in variable: ${e.name} (line ${line})`);
        case "field":
          if (this.g.globalNames.has(e.name)) return this.store(this.g.globals, e.name, idx, op, v, line);
          return this.store(f.self.vars, e.name, idx, op, v, line);
      }
    }
    const t = this.num(this.eval(e.obj, f), "an instance or object before the dot");
    if (t === GLOBAL) return this.store(this.g.globals, e.name, idx, op, v, line);
    if (t === LOCAL) return this.store(f.ctx.locals, e.name, idx, op, v, line);
    if (r.k === "unimpl") throw new NotImplemented(`Built-in variable: ${e.name} (line ${line})`);
    // Assigning through an object name sets the variable in every instance of it.
    for (const inst of this.g.targets(t, f)) {
      if (r.k === "ivar") this.storeInst(inst, e.name, r.d, idx, op, v, line);
      else this.store(inst.vars, e.name, idx, op, v, line);
    }
  }

  private storeInst(inst: Instance, name: string, d: InstVar, idx: number, op: AssignOp, v: Value, line: number): void {
    if (!d.set) throw new GmlError(`Cannot assign to the variable ${name} (line ${line})`);
    d.set(inst, op === "=" ? v : this.compound(op, d.get(inst, this.g, idx), v, line), this.g, idx);
  }

  private store(vars: Record<string, Slot>, name: string, idx: number, op: AssignOp, v: Value, line: number): void {
    if (op !== "=") v = this.compound(op, readSlot(vars, name, idx, line, !!this.g.pack.settings.zeroUninitializedVars), v, line);
    const s = vars[name];
    if (idx < 0) {
      if (typeof s === "object") s[0] = v;
      else vars[name] = v;
    } else if (typeof s === "object") {
      s[idx] = v;
    } else {
      const arr: Value[] = s === undefined ? [] : [s];
      arr[idx] = v;
      vars[name] = arr;
    }
  }

  private compound(op: AssignOp, old: Value, v: Value, line: number): Value {
    return this.binary(op.slice(0, -1) as BinaryOp, old, v, line);
  }
}

function readSlot(vars: Record<string, Slot>, name: string, idx: number, line: number, zeroUninit: boolean): Value {
  const s = vars[name];
  if (s === undefined) {
    if (zeroUninit) return 0;
    throw new GmlError(`Unknown variable ${name} (line ${line})`);
  }
  if (typeof s !== "object") {
    if (idx > 0) {
      if (zeroUninit) return 0;
      throw new GmlError(`Unknown variable ${name} or array index out of bounds (line ${line})`);
    }
    return s;
  }
  const i = idx < 0 ? 0 : idx;
  if (i >= s.length) {
    if (zeroUninit) return 0;
    throw new GmlError(`Unknown variable ${name} or array index out of bounds (line ${line})`);
  }
  // Cells of an array that were never assigned read as 0.
  return s[i] ?? 0;
}

/** `var` names anywhere in a piece of code are local to all of it. */
function collectLocals(body: Stmt[], out: Set<string>): void {
  for (const s of body) {
    switch (s.t) {
      case "var":
        for (const n of s.names) out.add(n);
        break;
      case "block":
        collectLocals(s.body, out);
        break;
      case "if":
        collectLocals([s.then], out);
        if (s.else) collectLocals([s.else], out);
        break;
      case "repeat":
      case "while":
      case "do":
      case "with":
        collectLocals([s.body], out);
        break;
      case "for":
        collectLocals([s.init, s.step, s.body], out);
        break;
      case "switch":
        collectLocals(s.body, out);
        break;
    }
  }
}
