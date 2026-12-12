import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { encodePng } from "@cactusquid/pack";
import { loadProject } from "../apps/spelunky/project.ts";

const { pack, pages, sounds } = loadProject();
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/pack/music", { recursive: true });
for (const [i, page] of pages.entries()) {
  writeFileSync("dist/pack/" + pack.atlas[i]!.file, encodePng(page));
}

for (const [file, bytes] of sounds) writeFileSync("dist/pack/music/" + file, bytes);
writeFileSync("dist/pack/game.json", JSON.stringify(pack));
// Keep the original Latin-1 file byte-for-byte, and serve a UTF-8 reading copy.
copyFileSync("COPYING.txt", "dist/COPYING.txt");
writeFileSync("dist/license.txt", pack.gameInfo!);
copyFileSync("packages/runner/fonts/LICENSE.txt", "dist/FONT-LICENSE.txt");
copyFileSync("apps/spelunky/index.html", "dist/index.html");
await Bun.build({
  entrypoints: ["apps/spelunky/main.ts"],
  outdir: "dist",
  minify: true,
  target: "browser",
});
console.log(`Built ${pack.roomOrder.length} rooms, ${pages.length} texture atlas page(s), ${sounds.size} audio files.`);
