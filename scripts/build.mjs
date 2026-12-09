// Builds the host (build/host.mjs) and the panel UI (build/ui/) with esbuild.

import { build } from "esbuild";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";

rmSync("build/ui", { recursive: true, force: true });
mkdirSync("build/ui", { recursive: true });

await build({
  entryPoints: ["host/main.ts"],
  outfile: "build/host.mjs",
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  // ws is CommonJS and requires its optional native helpers inside try/catch; give the bundle a require.
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  external: ["bufferutil", "utf-8-validate"],
  logLevel: "warning"
});

await build({
  entryPoints: ["ui/app.ts"],
  outfile: "build/ui/app.js",
  bundle: true,
  platform: "browser",
  target: "safari17",
  format: "iife",
  logLevel: "warning"
});
for (const file of ["index.html", "style.css", "skins.css"]) copyFileSync(`ui/${file}`, `build/ui/${file}`);
console.log("Built build/host.mjs and build/ui/");
