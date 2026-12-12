import { describe, expect, test } from "bun:test";
import { fixturePack, global } from "./fixture.ts";
import { Game } from "./game.ts";
import { EV, type PackAction, type PackSprite } from "./pack.ts";
import { NullGfx } from "./ports.ts";

const boxSprite: PackSprite = {
  name: "spr_box",
  width: 16,
  height: 16,
  originX: 0,
  originY: 0,
  bbox: { left: 0, right: 15, top: 0, bottom: 15 },
  precise: false,
  frames: [{ page: 0, x: 0, y: 0, w: 16, h: 16 }],
  masks: [],
};

function action(overrides: Partial<PackAction>): PackAction {
  return {
    libId: 1,
    id: 0,
    kind: 0,
    execType: 0,
    question: false,
    not: false,
    relative: false,
    appliesTo: -1,
    function: "",
    code: "",
    args: [],
    argKinds: [],
    ...overrides,
  };
}

const codeAct = (code: string, appliesTo = -1, extra: Partial<PackAction> = {}): PackAction =>
  action({ id: 603, kind: 7, execType: 2, appliesTo, args: [code], argKinds: [1], ...extra });

const varAct = (name: string, expr: string, appliesTo = -1, relative = false): PackAction =>
  action({ id: 611, kind: 6, execType: 2, appliesTo, relative, args: [name, expr], argKinds: [1, 0] });

const fnAct = (
  fn: string,
  args: string[] = [],
  argKinds: number[] = [],
  appliesTo = -1,
  extra: Partial<PackAction> = {},
): PackAction => action({ kind: 0, execType: 1, function: fn, args, argKinds, appliesTo, ...extra });

const customCodeAct = (
  code: string,
  args: string[] = [],
  argKinds: number[] = [],
  appliesTo = -1,
  extra: Partial<PackAction> = {},
): PackAction => action({ kind: 0, execType: 2, code, args, argKinds, appliesTo, ...extra });

const blockBegin = (appliesTo = -1): PackAction => action({ kind: 1, appliesTo });
const blockEnd = (): PackAction => action({ kind: 2 });
const elseAct = (): PackAction => action({ kind: 3 });
const exitAct = (appliesTo = -1): PackAction => action({ kind: 4, appliesTo });
const repeatAct = (countExpr: string, appliesTo = -1): PackAction =>
  action({ kind: 5, appliesTo, args: [countExpr], argKinds: [0] });

function makeGame(
  spec: Parameters<typeof fixturePack>[0],
  patch?: (pack: ReturnType<typeof fixturePack>) => void,
): Game {
  const pack = fixturePack({ sprites: [boxSprite], ...spec });
  patch?.(pack);
  const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
  g.start();
  return g;
}

describe("action applies_to (GM 6/7)", () => {
  test("kind=7 code action with applies_to=-2 swaps self and other in collision (Akuchizoku wbullet/piece shape)", () => {
    const g = makeGame(
      {
        objects: {
          wbullet: { sprite: 0, events: { create: "tag = 'bullet';" } },
          piece: { sprite: 0, events: { create: "tag = 'piece'; hp = 3;" } },
        },
        rooms: {
          r: {
            instances: [
              ["wbullet", 0, 0],
              ["piece", 0, 0],
            ],
          },
        },
      },
      (pack) => {
        pack.objects[0]!.events.push({
          type: EV.COLLISION,
          subtype: 1,
          actions: [
            codeAct(
              "global.seen_self = tag; global.seen_other = other.tag; hp -= 1; with (other) instance_destroy();",
              -2,
            ),
          ],
        });
      },
    );
    g.step();
    expect(global(g, "seen_self")).toBe("piece");
    expect(global(g, "seen_other")).toBe("bullet");
    expect(g.room.byObject.get(0)?.length ?? 0).toBe(0);
    const piece = g.room.byObject.get(1)?.[0];
    expect(piece).toBeDefined();
    expect(piece!.vars["hp"]).toBe(2);
  });

  test("kind=7 code action with applies_to=object visits family, snapshots count, skips destroyed, keeps original other", () => {
    const g = makeGame(
      {
        objects: {
          a: { sprite: 0, events: { create: "tag = 'A';" } },
          b: { sprite: 0, events: { create: "tag = 'B';" } },
          parent_t: { events: { create: "tag = 'P';" } },
          child_t: { parent: "parent_t", events: { create: "tag = 'C';" } },
        },
        rooms: {
          r: {
            creationCode: "global.log = '';",
            instances: [
              ["a", 0, 0],
              ["b", 0, 0],
              ["parent_t", 50, 0],
              ["child_t", 60, 0],
              ["parent_t", 70, 0],
            ],
          },
        },
      },
      (pack) => {
        // Object 0 (a) collides with object 1 (b); action applies to object 2 (parent_t family).
        // First instance creates a new child_t (must not be visited by this action) and destroys the 3rd parent_t (must be skipped).
        pack.objects[0]!.events.push({
          type: EV.COLLISION,
          subtype: 1,
          actions: [
            codeAct(
              "global.log += tag + ':' + other.tag + ';'; " +
                "if (x == 50) { instance_create(99, 0, child_t); with (parent_t) { if (x == 70) instance_destroy(); } }",
              2,
            ),
          ],
        });
      },
    );
    g.step();
    // Visits x=50 (P) and x=60 (C); skips destroyed x=70 and newly created x=99.
    // `other` is original collision partner B (GM 7.0 0x4b312a / GM 6.x 0x4a7c3a), NOT A.
    expect(global(g, "log")).toBe("P:B;C:B;");
  });

  test("kind=7 code action with applies_to < -2 executes zero times", () => {
    const g = makeGame(
      {
        objects: { o: {} },
        rooms: { r: { creationCode: "global.hit = 0;", instances: [["o", 0, 0]] } },
      },
      (pack) => {
        pack.objects[0]!.events.push({
          type: EV.STEP,
          subtype: 0,
          actions: [codeAct("global.hit += 1;", -3)],
        });
      },
    );
    g.step();
    expect(global(g, "hit")).toBe(0);
  });

  test("kind=6 variable action honors applies_to (-1, -2, object) and relative flag", () => {
    const g = makeGame(
      {
        objects: {
          a: { sprite: 0, events: { create: "v = 10;" } },
          b: { sprite: 0, events: { create: "v = 20;" } },
          c: { events: { create: "v = 1;" } },
        },
        rooms: {
          r: {
            instances: [
              ["a", 0, 0],
              ["b", 0, 0],
              ["c", 50, 0],
              ["c", 60, 0],
            ],
          },
        },
      },
      (pack) => {
        pack.objects[0]!.events.push({
          type: EV.COLLISION,
          subtype: 1,
          actions: [
            varAct("v", "other.v + 5", -1, false), // a.v = b.v + 5 = 25
            varAct("v", "other.v", -2, true), // b.v += a.v -> 20 + 25 = 45 (swapped!)
            varAct("v", "other.v", 2, true), // each c.v += original other (b.v = 45) -> 46
          ],
        });
      },
    );
    g.step();
    expect(g.room.byObject.get(0)![0]!.vars["v"]).toBe(25);
    expect(g.room.byObject.get(1)![0]!.vars["v"]).toBe(45);
    expect(g.room.byObject.get(2)!.map((i) => i.vars["v"])).toEqual([46, 46]);
  });

  test("kind=0 function and custom code actions honor applies_to (-1, -2, object) and evaluate args per target", () => {
    const g = makeGame(
      {
        objects: {
          a: { sprite: 0, events: { create: "k = 2;" } },
          b: { sprite: 0, events: { create: "k = 3;" } },
          c: { events: { create: "k = x;" } },
        },
        rooms: {
          r: {
            creationCode: "global.out = '';",
            instances: [
              ["a", 0, 0],
              ["b", 0, 0],
              ["c", 40, 0],
              ["c", 80, 0],
            ],
          },
        },
      },
      (pack) => {
        pack.objects[0]!.events.push({
          type: EV.COLLISION,
          subtype: 1,
          actions: [
            // Custom execType=2 action on `other` (-2): self=b (k=3), other=a (k=2), argument0 evaluated per target.
            customCodeAct("global.out += string(k) + '/' + string(other.k) + '/' + string(argument0) + ';';", ["k + other.k"], [0], -2),
            // Custom execType=2 action on object `c` (2): self=each c, other=b (k=3), argument0 evaluated per c!
            customCodeAct("global.out += string(k) + ':' + string(other.k) + ':' + string(argument0) + ';';", ["k + 1"], [0], 2),
            // Function action on `other` (-2): destroys b.
            fnAct("action_kill_object", [], [], -2),
          ],
        });
      },
    );
    g.step();
    expect(global(g, "out")).toBe("3/2/5;40:3:41;80:3:81;");
    expect(g.room.byObject.get(0)?.length).toBe(1);
    expect(g.room.byObject.get(1)?.length ?? 0).toBe(0);
  });

  test("question action with applies_to=-2 swaps self/other for test, keeps original self/other for then/else", () => {
    const g = makeGame(
      {
        objects: {
          a: { sprite: 0, events: { create: "tag = 'A'; flag = 0;" } },
          b: { sprite: 0, events: { create: "tag = 'B'; flag = 1;" } },
        },
        rooms: {
          r: {
            creationCode: "global.branch = '';",
            instances: [
              ["a", 0, 0],
              ["b", 0, 0],
            ],
          },
        },
      },
      (pack) => {
        pack.objects[0]!.events.push({
          type: EV.COLLISION,
          subtype: 1,
          actions: [
            fnAct("action_if_variable", ["flag", "1", "0"], [0, 0, 4], -2, { question: true }),
            codeAct("global.branch = 'then:' + tag + ':' + other.tag;"),
            elseAct(),
            codeAct("global.branch = 'else:' + tag + ':' + other.tag;"),
          ],
        });
      },
    );
    g.step();
    expect(global(g, "branch")).toBe("then:A:B");
  });

  test("question action with applies_to=object applies `not` per instance, short-circuits AND, and is vacuously true for 0 instances", () => {
    const runCase = (vals: number[], not: boolean) => {
      const g = makeGame(
        {
          objects: {
            ctrl: { sprite: 0, events: { create: "tag = 'CTRL';" } },
            partner: { sprite: 0, events: { create: "tag = 'PARTNER';" } },
            item: {},
          },
          rooms: {
            r: {
              creationCode: "global.evals = ''; global.branch = '';",
              instances: [
                ["ctrl", 0, 0],
                ["partner", 0, 0],
                ...vals.map((v, idx): [string, number, number] => ["item", 100 + idx * 20, v]),
              ],
            },
          },
        },
        (pack) => {
          // Initialize each item's `val` from its y coordinate.
          pack.objects[2]!.events.push({
            type: EV.CREATE,
            subtype: 0,
            actions: [codeAct("val = y;")],
          });
          // Question applies to `item` (index 2) during ctrl-partner collision.
          pack.objects[0]!.events.push({
            type: EV.COLLISION,
            subtype: 1,
            actions: [
              customCodeAct(
                "global.evals += string(val) + '(' + other.tag + '),'; return val;",
                [],
                [],
                2,
                { question: true, not },
              ),
              codeAct("global.branch = 'then:' + tag + ':' + other.tag;"),
              elseAct(),
              codeAct("global.branch = 'else:' + tag + ':' + other.tag;"),
            ],
          });
        },
      );
      g.step();
      return { evals: global(g, "evals"), branch: global(g, "branch") };
    };

    // All true -> evaluates all, takes then with original (ctrl, partner).
    expect(runCase([1, 1], false)).toEqual({ evals: "1(PARTNER),1(PARTNER),", branch: "then:CTRL:PARTNER" });
    // First false -> short-circuits immediately (second instance NOT evaluated), takes else.
    expect(runCase([0, 1], false)).toEqual({ evals: "0(PARTNER),", branch: "else:CTRL:PARTNER" });
    // Per-instance `not`: [1, 0] with not=true -> instance 0 becomes !true = false -> short-circuits!
    // (OpenGMK would evaluate both and take the last instance's value `0`, inverted to `true`.)
    expect(runCase([1, 0], true)).toEqual({ evals: "1(PARTNER),", branch: "else:CTRL:PARTNER" });
    // Per-instance `not`: [0, 0] with not=true -> [!false, !false] = true -> takes then.
    expect(runCase([0, 0], true)).toEqual({ evals: "0(PARTNER),0(PARTNER),", branch: "then:CTRL:PARTNER" });
    // Zero instances -> vacuously true regardless of `not` (GM 7.0 0x4b3213 / GM 6.x 0x4a7d23).
    expect(runCase([], false)).toEqual({ evals: "", branch: "then:CTRL:PARTNER" });
    expect(runCase([], true)).toEqual({ evals: "", branch: "then:CTRL:PARTNER" });
  });

  test("control-flow actions (block, repeat, exit) ignore applies_to and run body on original self/other", () => {
    const g = makeGame(
      {
        objects: {
          a: { sprite: 0, events: { create: "tag = 'A'; n = 2;" } },
          b: { sprite: 0, events: { create: "tag = 'B'; n = 5;" } },
        },
        rooms: {
          r: {
            creationCode: "global.log = '';",
            instances: [
              ["a", 0, 0],
              ["b", 0, 0],
            ],
          },
        },
      },
      (pack) => {
        pack.objects[0]!.events.push({
          type: EV.COLLISION,
          subtype: 1,
          actions: [
            repeatAct("n", -2), // ignores applies_to=-2: evaluates n on self (a.n = 2)
            blockBegin(-2), // ignores applies_to=-2
            codeAct("global.log += tag + ':' + other.tag + ';';"),
            blockEnd(),
            exitAct(-2), // ignores applies_to=-2: stops the event
            codeAct("global.log += 'AFTER_EXIT';"),
          ],
        });
      },
    );
    g.step();
    expect(global(g, "log")).toBe("A:B;A:B;");
  });
});

describe("pending sceneChange stops remaining actions (GM 6/7)", () => {
  test("room_goto stops subsequent actions, block tail, repeat iterations, and remaining applies_to instances", () => {
    const g = makeGame(
      {
        objects: {
          runner: {},
          target: {},
        },
        rooms: {
          r1: {
            creationCode: "global.log = '';",
            instances: [
              ["runner", 0, 0],
              ["target", 10, 0],
              ["target", 20, 0],
            ],
          },
          r2: {},
        },
      },
      (pack) => {
        pack.objects[0]!.events.push({
          type: EV.STEP,
          subtype: 0,
          actions: [
            repeatAct("3"),
            blockBegin(),
            codeAct("global.log += 't' + string(x) + ';'; if (x == 10) room_goto(r2);", 1),
            codeAct("global.log += 'after_in_block;';"),
            blockEnd(),
            codeAct("global.log += 'after_repeat;';"),
          ],
        });
      },
    );
    g.step();
    expect(g.room.index).toBe(1);
    // Only the first target (x=10) ran; x=20, after_in_block, repeat iterations 2..3, and after_repeat were all skipped.
    expect(global(g, "log")).toBe("t10;");
  });

  test("question triggering room_goto does not execute its then or else branch", () => {
    const g = makeGame(
      {
        objects: { runner: {} },
        rooms: {
          r1: { creationCode: "global.log = '';", instances: [["runner", 0, 0]] },
          r2: {},
        },
      },
      (pack) => {
        pack.objects[0]!.events.push({
          type: EV.STEP,
          subtype: 0,
          actions: [
            customCodeAct("global.log += 'q;'; room_goto(r2); return 1;", [], [], -1, { question: true }),
            codeAct("global.log += 'then;';"),
            elseAct(),
            codeAct("global.log += 'else;';"),
            codeAct("global.log += 'after;';"),
          ],
        });
      },
    );
    g.step();
    expect(g.room.index).toBe(1);
    expect(global(g, "log")).toBe("q;");
  });
});
