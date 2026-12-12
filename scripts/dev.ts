import { resolve, sep } from "node:path";

const root = resolve("dist");
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.PORT ?? 3000),
  async fetch(request) {
    const path = new URL(request.url).pathname;
    const filename = resolve(root, path === "/" ? "index.html" : "." + path);
    if (filename.startsWith(root + sep)) {
      const file = Bun.file(filename);
      if (await file.exists()) return new Response(file);
    }
    return new Response("Not found", { status: 404 });
  },
});
console.log(`Spelunky is running at ${server.url}`);
