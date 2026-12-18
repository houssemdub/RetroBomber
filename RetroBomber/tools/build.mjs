import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { MODULES, stripEsm } from "./build_common.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(ROOT, "..");

const zipPath = path.join(REPO_ROOT, "neobombe.zip");
const zipB64 = fs.existsSync(zipPath) ? fs.readFileSync(zipPath).toString("base64") : "";
const biosZipPath = path.join(REPO_ROOT, "neogeo.zip");
const biosZipB64 = fs.existsSync(biosZipPath) ? fs.readFileSync(biosZipPath).toString("base64") : "";

const parts = [
  `const EMBEDDED_ZIP_B64 = ${zipB64 ? JSON.stringify(zipB64) : "undefined"};`,
  `const EMBEDDED_BIOS_ZIP_B64 = ${biosZipB64 ? JSON.stringify(biosZipB64) : "undefined"};`,
];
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
