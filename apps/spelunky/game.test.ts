import { expect, test } from "bun:test";
import { collectNames, parse } from "@cactusquid/gml";
import { functions, Game, MemoryStorage, NullGfx, NullHost } from "@cactusquid/runner";
import { loadProject } from "./project.ts";

const { pack, sounds } = loadProject();
const room = (g: Game) => pack.rooms[g.room.index]!.name;
const find = (g: Game, name: string) => g.room.all.find(i => pack.objects[i.object]?.name === name);
function step(g: Game, count: number) {
  for (let i = 0; i < count; i++) g.step();
}
function press(g: Game, key: number) {
  g.keyDown(key);
  g.step();
  g.keyUp(key);
}

test("GM8 resource slots, settings and all loose audio survive packing", () => {
  expect(pack.gmVersion).toBe("8.0");
  expect(pack.roomOrder.map(i => pack.rooms[i]?.name).slice(0, 2)).toEqual(["rScreenInit", "rIntro"]);
  expect(pack.roomOrder).toHaveLength(30);
  expect(pack.sprites.filter(Boolean)).toHaveLength(804);
  expect(pack.scripts.filter(Boolean)).toHaveLength(139);
  expect(pack.objects.filter(Boolean)).toHaveLength(453);
  expect(pack.settings).toMatchObject({ f4FullscreenToggle: true, escCloseGame: false, f9Screenshot: true });
  expect(sounds.size).toBe(62);
  expect(pack.music!.filter(m => m.file.endsWith(".ogg"))).toHaveLength(8);
  for (const [file, bytes] of sounds) {
    expect(bytes.toString("ascii", 0, 4)).toBe(file.endsWith(".ogg") ? "OggS" : "RIFF");
  }
});

test("project GML parses and every function and drag-and-drop action resolves", () => {
  const names = { called: new Set<string>(), read: new Set<string>(), assigned: new Set<string>() };
  const read = (code: string) => collectNames(parse(code), names);
  for (const script of pack.scripts) if (script) read(script.code);
  for (const obj of pack.objects) {
    if (!obj) continue;
    for (const event of obj.events) {
      for (const a of event.actions) {
        if (a.kind === 7) read(a.args[0]!);
        if (a.function) names.called.add(a.function);
      }
    }
  }
  for (const r of pack.rooms) {
    if (!r) continue;
    read(r.creationCode);
    for (const instance of r.instances) read(instance.creationCode);
  }
  const scripts = new Set(pack.scripts.map(s => s?.name));
  expect([...names.called].filter(n => !scripts.has(n) && !Object.hasOwn(functions, n))).toEqual([]);
});

function enterTutorial(storage = new MemoryStorage()) {
  const g = new Game(pack, { gfx: new NullGfx(), seed: 2, storage });
  g.start();
  expect(room(g)).toBe("rIntro");
  expect(g.window.fullscreen).toBe(false);
  expect(g.fonts.get(Number(g.globals.myFontSmall))?.glyphs[65]?.[4]).toBe(8);
  for (let i = 0; i < 32; i++) {
    if (i === 1 || i === 21) press(g, 13);
    else g.step();
  }
  expect(room(g)).toBe("rTitle");
  g.step();
  press(g, 13);
  step(g, 13);
  expect(g.music.isPlaying(Number(g.globals.musTitle))).toBe(true);
  g.keyDown(37);
  step(g, 67);
  g.keyDown(38);
  for (let i = 0; i < 45 && room(g) === "rTitle"; i++) g.step();
  g.clearInput();
  expect(room(g)).toBe("rTutorial");
  return g;
}

test("keyboard play, pause and resume use the original tutorial and sprite HUD", () => {
  const g = enterTutorial();
  step(g, 40);
  expect(g.music.isPlaying(Number(g.globals.musCave))).toBe(true);
  const player = find(g, "oPlayer1")!;
  const { x, y } = player;
  press(g, 27);
  expect(find(g, "oScreen")!.vars.paused).toBe(1);
  g.keyDown(39);
  step(g, 12);
  expect(player.x).toBe(x);
  press(g, 27);
  g.keyDown(90);
  step(g, 6);
  expect(player.x).toBeGreaterThan(x);
  expect(player.y).toBeLessThan(y);
  expect(g.errorOccurred).toBe(false);
});

test("generated levels, transitions, ending and saved scores", () => {
  const storage = new MemoryStorage();
  const g = enterTutorial(storage);
  const levels: number[] = [];
  const rooms = new Set<string>();
  let previous = "", frame = 0;
  for (let i = 0; i < 4000 && room(g) !== "rHighscores"; i++) {
    const name = room(g);
    if (name !== previous) {
      rooms.add(name);
      previous = name;
      frame = 0;
      g.clearInput();
    }
    const transition = name.startsWith("rTransition");
    if (transition || name === "rEnd3" || name === "rCredits2") {
      const key = transition ? 88 : 13;
      if (frame % 20 === 1) g.keyDown(key);
      if (frame % 20 === 3) g.keyUp(key);
    }
    // Accelerate traversal only in this test. Let the original collision,
    // animation, room generation, win and score scripts handle the rest.
    if (name === "rOlmec" && frame === 510) {
      const lava = find(g, "oLava")!;
      const boss = find(g, "oOlmec")!;
      boss.x = lava.x + 2;
      boss.y = lava.y + 6;
      boss.bboxStale = true;
    }
    if ((frame === 20 && (name === "rTutorial" || name.startsWith("rLevel"))) ||
        (frame === 530 && name === "rOlmec")) {
      levels.push(Number(g.globals.currLevel));
      const door = name === "rOlmec" ? find(g, "oXEnd")! :
        g.room.all.find(i => pack.objects[i.object]?.name === "oExit" && i.vars.type === "Exit")!;
      const player = find(g, "oPlayer1")!;
      player.vars.invincible = 100;
      player.x = door.x + 8;
      player.y = door.y + 8;
      player.bboxStale = true;
      g.keyDown(38);
    }
    g.step();
    frame++;
  }
  expect(levels).toEqual(Array.from({ length: 17 }, (_, i) => i));
  for (const name of ["rEnd", "rEnd2", "rEnd3", "rCredits2"]) expect(rooms.has(name)).toBe(true);
  expect(room(g)).toBe("rHighscores");
  expect(g.highscores[5]).toEqual({ name: "WINS", score: 4000001 });
  g.requestEnd();
  g.step();
  expect(g.files.fileExists("stats.txt")).toBe(true);
  const next = new Game(pack, { gfx: new NullGfx(), seed: 2, storage });
  next.start();
  expect(next.highscores).toEqual(g.highscores);
  expect(next.globals.firstTime).toBe(0);
  expect(next.globals.enemyKills).toEqual(g.globals.enemyKills);
}, 30000);

test("the title's F2 editor saves a level that F3 can list", () => {
  const g = new Game(pack, { gfx: new NullGfx(), seed: 1 });
  g.start();
  step(g, 900);
  expect(room(g)).toBe("rTitle");
  press(g, 113);
  expect(room(g)).toBe("rLevelEditor");
  for (const key of [84, 69, 83, 84, 13]) press(g, key);
  expect(find(g, "oLevelEditor")!.vars.levelName).toBe("TEST");
  press(g, 27);
  press(g, 89);
  expect(g.files.fileExists("levels/test.lvl")).toBe(true);
  expect(room(g)).toBe("rTitle");
  press(g, 114);
  expect(room(g)).toBe("rLoadLevel");
  expect(find(g, "oLoadLevel")!.vars.numLevels).toBe(1);
});

test("the original gamepad object translates joystick axes, POV and one-based buttons", () => {
  const pad = { axes: [1, 0, 0], buttons: [0, 1], pov: -1 };
  const host = Object.assign(new NullHost(), { joystick: (id: number) => id === 1 ? pad : undefined });
  const g = new Game(pack, { gfx: new NullGfx(), seed: 1, host });
  g.start();
  g.step();
  const controller = find(g, "oGamepad")!;
  expect(controller.vars.right).toBe(1);
  expect(controller.vars.jumpPressed).toBe(1);
  pad.axes[0] = 0;
  pad.buttons[1] = 0;
  pad.pov = 270;
  g.step();
  expect(controller.vars.left).toBe(1);
  expect(controller.vars.jumpReleased).toBe(1);
});
