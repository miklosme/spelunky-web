import { boot } from "@cactusquid/web";

const status = document.querySelector<HTMLElement>("#status")!;
let failed = false;

function onError(error: unknown) {
  failed = true;
  status.textContent = `The game stopped. ${error instanceof Error ? error.message : String(error)}`;
}

try {
  const { game } = await boot({
    canvas: document.querySelector("canvas")!,
    packUrl: "./pack/",
    onError,
    onEnd() {
      status.textContent = "Game closed. Reload to play again.";
    },
  });
  if (!failed && !game.ended) {
    status.textContent = "";

    // Spelunky writes stats.txt in its Game End event. A page restored from
    // the back-forward cache is still playing, so leave that session alone.
    window.addEventListener("pagehide", event => {
      if (!event.persisted && !failed && !game.ended) {
        game.requestEnd();
        game.step();
      }
    });
  }
} catch (error) {
  onError(error);
}
