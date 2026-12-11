import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(ROOT, "..");

const MODULES = [
  "src/bios/neopen_bios.js",
  "src/rom/zip_loader.js",
  "src/bios/open_bios.js",
  "src/gpu/gpu.js",
  "src/audio/ym2610.js",
  "src/audio/z80.js",
  "src/audio/apu.js",
  "src/input/input.js",
  "src/cpu/cpu.js",
  "src/cpu/lifter.js",
  "src/rebrand/rebrand.js",
  "src/cheats/cheats.js",
  "src/storage/storage.js",
  "src/main.js",
];

function stripEsm(code) {
  return code
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)/gm, "")
    .replace(/^\s*export\s*\{[^}]*\};?\s*$/gm, "");
}

const zipPath = path.join(REPO_ROOT, "neobombe.zip");
const zipB64 = fs.existsSync(zipPath) ? fs.readFileSync(zipPath).toString("base64") : "";

const parts = [`const EMBEDDED_ZIP_B64 = ${zipB64 ? JSON.stringify(zipB64) : "undefined"};`];
for (const rel of MODULES) {
  const full = path.join(ROOT, rel);
  parts.push(`// === ${rel} ===\n` + stripEsm(fs.readFileSync(full, "utf8")));
}

const iife = `(() => {\n"use strict";\n${parts.join("\n\n")}\n})();`;
new vm.Script(iife, { filename: "RetroBomber.bundle.js" });

const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const bundledHtml = html.replace(
  '<script type="module" src="./src/main.js"></script>',
  () => `<script>\n${iife}\n</script>`
);

const outDir = path.join(ROOT, "dist");
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, "RetroBomber.html");
fs.writeFileSync(outFile, bundledHtml, "utf8");
console.log(`Built standalone offline bundle: ${outFile} (${bundledHtml.length} bytes)`);
