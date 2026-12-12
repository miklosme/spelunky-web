# Spelunky Classic for the web

Spelunky © 2008, 2009 Derek Yu and Mossmouth, LLC.

This is an unofficial web mod of Spelunky Classic 1.1. The [Spelunky User License](COPYING.txt) applies to the game and its source. You may not sell them. Keep the license and copyright notices intact when sharing the game.

## Play locally

Install Bun, then run

```sh
bun install --frozen-lockfile
bun run dev
```

Open [localhost:3000](http://127.0.0.1:3000/) in a browser with WebGL 2 and Web Audio. The dev command builds once and serves the static site. Restart it after editing the source.

Press **Enter** to skip each intro scene. At the title, walk left to the **START** door and press **↑**. The first visit leads to the tutorial. Audio starts once the browser accepts a keypress or click.

| Keys | Action |
| --- | --- |
| Arrow keys | Move, climb, crouch or enter a door |
| Z / X | Jump / whip or use an item |
| ↓ + X | Pick up an item |
| Shift / C | Run / cycle equipment |
| A / S | Bomb / rope shortcuts |
| P / M | Purchase / toggle music |
| Esc / F4 | Pause or resume / toggle fullscreen |
| F2 / F3 at the title | Edit / load custom levels |

The game starts windowed. It checks for a gamepad on startup. High scores, stats and editor files stay in browser storage for this site.

## Build and deploy

- `bun run typecheck` checks the workspaces.
- `bun test` runs the runtime and game tests. The progression test moves the player to each exit and places Olmec in lava to exercise the transitions, ending and saved scores.
- `bun run build` writes a self-contained static site to `dist/`. All asset paths are relative, including under a project subdirectory.

For GitHub Pages, select **GitHub Actions** as the source in **Settings → Pages**. The [Pages workflow](.github/workflows/pages.yml) runs on pushes to `master` and manual dispatch. It checks the code and tests, then uploads and deploys only `dist/`.

## Source and runtime

The build reads [the original GM8 project](source/spelunky.gmk) directly. It preserves resource IDs, imports the room and object events, and packs the original sprites and backgrounds into a texture atlas. The browser interprets the GML and handles SuperSound calls through Web Audio. No Windows executable or DLL runs in the browser.

- The project, [original notes](source/readme.txt) and license come from [videogamepreservation/spelunky](https://github.com/videogamepreservation/spelunky/tree/183a8382f58aec1d343cfc8af0e1d1474b0cf7f0).
- The eight OGG tracks and 54 WAV effects referenced by the project come from [gondur/spelunky-classic-1.1](https://github.com/gondur/spelunky-classic-1.1/tree/9a9e3e865d489510bbc34e7bb1dc5006c5c3823c/sound). Music by George Buzinkai and Jonathan Perry.
- The GML parser, packer, runner and WebGL host were copied from [Cactusquid](https://github.com/miklosme/cactusquid/tree/2977d70addbc924de0e42cd9381072d02cb91170). Extensions include a GM8 reader for this project, drag-and-drop actions, fixed-width sprite fonts, blend factors, joystick input and high scores. Tests tied to Cactusquid's separate game archive are omitted.
