import { build } from "vite";
import { cp, mkdir, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

const watch = process.argv.includes("--watch");
const outDir = resolve("dist");
await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });
await cp("public", outDir, { recursive: true });

const packageFile = await readFile("node_modules/signalsmith-stretch/SignalsmithStretch.mjs", "utf8");
const wrapperStart = packageFile.indexOf("if (typeof exports === 'object'");
if (wrapperStart === -1 || !packageFile.slice(0, wrapperStart).includes("var SignalsmithStretch")) {
  throw new Error("The locked Signalsmith package layout has changed.");
}
const dsp = {
  name: "signalsmith-wasm",
  resolveId(id) { if (id === "virtual:signalsmith-wasm") return "\0" + id; },
  load(id) {
    if (id === "\0virtual:signalsmith-wasm") {
      return packageFile.slice(0, wrapperStart) + "\nexport default SignalsmithStretch;";
    }
  },
};

const base = { configFile: false, publicDir: false, base: "./",
  build: { outDir, emptyOutDir: false, target: "chrome116", modulePreload: { polyfill: false },
    watch: watch ? {} : null, minify: !watch } };

await build({
  ...base,
  build: {
    ...base.build,
    rollupOptions: {
      input: { popup: "popup.html", offscreen: "offscreen.html", background: "src/background/background.ts" },
      output: { entryFileNames: "[name].js", chunkFileNames: "chunks/[name]-[hash].js" },
    },
  },
});
for (const [name, entry] of Object.entries({
  media: "src/media/controller.ts",
  pitch: "src/audio/pitch.worklet.ts",
  limiter: "src/audio/limiter.worklet.ts",
})) {
  await build({
    ...base,
    plugins: name === "pitch" ? [dsp] : [],
    build: { ...base.build, lib: { entry, name, formats: ["iife"], fileName: () => name + ".js" } },
  });
}
