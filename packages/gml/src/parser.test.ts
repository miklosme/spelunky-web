import { expect, test } from "bun:test";
import { collectNames, GmlSyntaxError, parse, parseExpression, type Expr } from "./index.ts";

/** Writes an expression tree back with every operation in brackets, to show how it was grouped. */
function show(e: Expr): string {
  switch (e.t) {
    case "num": return String(e.v);
    case "str": return JSON.stringify(e.v);
    case "name": return e.name;
    case "dot": return `${show(e.obj)}.${e.name}`;
    case "index": return `${show(e.target)}[${show(e.i)}${e.j ? `,${show(e.j)}` : ""}]`;
    case "call": return `${e.name}(${e.args.map(show).join(",")})`;
    case "unary": return `(${e.op}${show(e.e)})`;
    case "binary": return `(${show(e.l)} ${e.op} ${show(e.r)})`;
  }
}
const grouped = (src: string) => show(parseExpression(src));

test("arithmetic binds tighter than comparison, comparison tighter than logic", () => {
  expect(grouped("1 + 2 * 3")).toBe("(1 + (2 * 3))");
  expect(grouped("a + 1 > b * 2")).toBe("((a + 1) > (b * 2))");
  expect(grouped("a > 1 and b < 2")).toBe("((a > 1) && (b < 2))");
  expect(grouped("7 div 2 mod 3")).toBe("((7 div 2) mod 3)");
});

test("and, or and xor share one precedence level and group left to right", () => {
  expect(grouped("a or b and c")).toBe("((a || b) && c)");
  expect(grouped("a && b || c ^^ d")).toBe("(((a && b) || c) ^^ d)");
});

test("a single = compares inside an expression", () => {
  expect(grouped("a = b")).toBe("(a == b)");
  expect(grouped("round(random(100))=1 and t.m=0")).toBe("((round(random(100)) == 1) && (t.m == 0))");
});

test("a unary operator applies to the next operand only", () => {
  expect(grouped("!a = b")).toBe("((!a) == b)");
  expect(grouped("-a * b")).toBe("((-a) * b)");
  expect(grouped("not a and b")).toBe("((!a) && b)");
});

test("literals: hexadecimal, both quote styles, no escapes", () => {
  expect(grouped("$ff")).toBe("255");
  expect(grouped(`'it"s'`)).toBe(JSON.stringify('it"s'));
  expect(grouped(`"a\\b"`)).toBe(JSON.stringify("a\\b"));
});

test("member access, array indices and calls chain", () => {
  expect(grouped("other.speed[2]")).toBe("other.speed[2]");
  expect(grouped("grid[i, j + 1]")).toBe("grid[i,(j + 1)]");
  expect(grouped("(100001).x")).toBe("100001.x");
  expect(grouped("f(1,2,)")).toBe("f(1,2)");
});

test("statements need no semicolons and accept Pascal spellings", () => {
  const code = parse(`
    x = 1 y := 2
    if x = 1 then begin y += 1 end else y -= 1
    if (x <> y) x = y;
  `);
  expect(code.map((s) => s.t)).toEqual(["assign", "assign", "if", "if"]);
});

test("loops, with, switch and var", () => {
  const code = parse(`
    var i, total;
    for (i = 0; i < 10; i += 1) { if i = 5 continue; total += i }
    repeat 3 total += 1
    while (total > 0) total -= 1
    do total += 1 until total > 5
    with (other) { x = 0; exit }
    switch (total) { case 1: case 2: x = 1; break; default: x = 2 }
    return total
  `);
  expect(code.map((s) => s.t)).toEqual(["var", "for", "repeat", "while", "do", "with", "switch", "return"]);
});

test("comments are skipped, and an unfinished block comment runs to the end", () => {
  expect(parse("x = 1 // note\n/* block */ y = 2").length).toBe(2);
  expect(parse("x = 1 /* never closed").length).toBe(1);
});

test("a syntax error names its line", () => {
  expect(() => parse("x = 1\ny = )")).toThrow(GmlSyntaxError);
  try {
    parse("x = 1\ny = )");
  } catch (e) {
    expect((e as GmlSyntaxError).line).toBe(2);
  }
});

test("collectNames sorts names into called, read and assigned", () => {
  const names = collectNames(parse("var t; if a(1) { b(c(2)) } x = d() + e[f()] + y  o.z = t  n += 1  grid[i, 2] = other.w"));
  expect([...names.called].sort()).toEqual(["a", "b", "c", "d", "f"]);
  expect([...names.assigned].sort()).toEqual(["grid", "t", "x", "z"]);
  expect([...names.read].sort()).toEqual(["e", "i", "n", "o", "other", "t", "w", "y"]);
});
