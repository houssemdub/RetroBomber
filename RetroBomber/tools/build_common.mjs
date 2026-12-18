export const MODULES = [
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

export function stripEsm(code) {
  return code
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*import\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)/gm, "")
    .replace(/^\s*export\s*\{[^}]*\};?\s*$/gm, "");
}
