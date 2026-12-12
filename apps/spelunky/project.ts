import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseMusicMeta, readGmk } from "@cactusquid/pack";

const source = join(import.meta.dir, "../../source");

export function loadProject() {
  const { pack, pages } = readGmk(readFileSync(join(source, "spelunky.gmk")));
  // The GMK's Game Information dialog contains the license in RTF.
  pack.gameInfo = readFileSync(join(source, "../COPYING.txt"), "latin1");
  // Use scrInit's own config reader. Start windowed and enable a gamepad if
  // present. The remaining fields keep the defaults from the GMK.
  pack.includedFiles = [{
    name: "settings.cfg", exportKind: 2, exportFolder: "", overwrite: false, removeAtEnd: false,
    content: "0\r\n1\r\n1\r\n1\r\n3\r\n15\r\n15\r\n",
  }];

  // SuperSound loads loose files by name. Package only files referenced in the project.
  const music = pack.objects.find(o => o?.name === "oMusic");
  if (!music) throw new Error("Missing oMusic object");
  const code = music.events.flatMap(e => e.actions.flatMap(a => a.args)).join("\n");
  const sounds = new Map<string, Buffer>();
  for (const match of code.matchAll(/SS_LoadSound\("sound\/(\w+\.(?:ogg|wav))"/g)) {
    const file = match[1]!;
    sounds.set(file, readFileSync(join(source, "sound", file)));
  }
  pack.music = Array.from(sounds, ([file, bytes]) => ({ name: file, file, meta: parseMusicMeta(file, bytes) }));
  return { pack, pages, sounds };
}
