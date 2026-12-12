import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveResourceStems } from "./names.ts";

/** All the code of a dump, for tools that check it without building a pack. */
export interface DumpCode {
  /** Every piece of GML: scripts, code actions, room and instance creation code. */
  blocks: { where: string; code: string }[];
  /** The functions that drag-and-drop actions call. */
  actionFunctions: string[];
  /** The names of the game's scripts. */
  scripts: string[];
  /** The names of all resources (sprites, objects, rooms and so on) and user-defined constants. */
  resources: string[];
}

const ACTION_CODE = 7;
const EXEC_FUNCTION = 1;

/** Collects the code of a decompiled dump (`decompiled/<folder>/dump`). Nothing in it is executed. */
export function readCode(dump: string): DumpCode {
  const out: DumpCode = { blocks: [], actionFunctions: [], scripts: [], resources: [] };
  const game = JSON.parse(readFileSync(join(dump, "game.json"), "latin1"));
  for (const list of Object.values(game.resources ?? {})) {
    for (const entry of list as { name?: string }[]) if (entry?.name) out.resources.push(entry.name);
  }
  for (const [name] of game.settings?.constants ?? []) out.resources.push(name);
  const files = (kind: string, extension: string) => {
    const dir = join(dump, kind);
    if (!existsSync(dir)) return [];
    const out: { name: string; text: string }[] = [];
    for (const entry of resolveResourceStems(game.resources?.[kind] ?? [])) {
      const path = join(dir, `${entry.stem}${extension}`);
      if (existsSync(path)) out.push({ name: entry.name, text: readFileSync(path, "latin1") });
    }
    return out;
  };
  const actions = new Set<string>();

  for (const { name, text } of files("scripts", ".gml")) {
    out.scripts.push(name);
    out.blocks.push({ where: `script ${name}`, code: text });
  }
  for (const { name, text } of files("objects", ".json")) {
    for (const event of JSON.parse(text).events ?? []) {
      for (const action of event.actions ?? []) {
        if (action.kind === ACTION_CODE) out.blocks.push({ where: `object ${name}, ${event.name}`, code: action.args[0] ?? "" });
        else if (action.exec_type === EXEC_FUNCTION && action.function) actions.add(action.function);
      }
    }
  }
  for (const { name, text } of files("rooms", ".json")) {
    const room = JSON.parse(text);
    if (room.creation_code) out.blocks.push({ where: `room ${name}`, code: room.creation_code });
    for (const instance of room.instances ?? []) {
      if (instance.creation_code) out.blocks.push({ where: `room ${name}, instance ${instance.id}`, code: instance.creation_code });
    }
  }
  out.actionFunctions = [...actions].sort();
  return out;
}
