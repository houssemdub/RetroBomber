import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { MODULES, stripEsm } from "./build_common.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(ROOT, "..");

const parts = ["const EMBEDDED_ZIP_B64 = undefined;"];
for (const rel of MODULES) {
  const full = path.join(ROOT, rel);
  parts.push(`// === ${rel} ===\n` + stripEsm(fs.readFileSync(full, "utf8")));
}

const iife = `(() => {\n"use strict";\n${parts.join("\n\n")}\n})();`;
new vm.Script(iife, { filename: "RetroBomber.pages.js" });

const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const bundledHtml = html.replace(
  '<script type="module" src="./src/main.js"></script>',
  () => `<script>\n${iife}\n</script>`
);

const outDir = path.join(REPO_ROOT, "docs");
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, "index.html");
fs.writeFileSync(outFile, bundledHtml, "utf8");
console.log(`Built ROMless GitHub Pages bundle: ${outFile} (${bundledHtml.length} bytes)`);
