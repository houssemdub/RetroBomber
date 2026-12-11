import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { parseZipEntries, extractNeoBombeRomSet } from "../src/rom/zip_loader.js";
import { OpenNeoBios } from "../src/bios/open_bios.js";
import { NeoGpu } from "../src/gpu/gpu.js";
import { NeoApu } from "../src/audio/apu.js";
import { Input, BUTTON } from "../src/input/input.js";
import { M68kCpu } from "../src/cpu/cpu.js";
import { attachLifter } from "../src/cpu/lifter.js";
import { applyRebrand } from "../src/rebrand/rebrand.js";
import { Cheats } from "../src/cheats/cheats.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(ROOT, "..");

function hashU16(arr) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < arr.length; i++) {
    h ^= arr[i] & 0xFF;
    h = Math.imul(h, 16777619) >>> 0;
    h ^= (arr[i] >> 8) & 0xFF;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

async function main() {
  const zipPath = path.join(REPO_ROOT, "neobombe.zip");
  const entries = await parseZipEntries(fs.readFileSync(zipPath));
  const rom = extractNeoBombeRomSet(entries);
  applyRebrand(rom.pRom);

  const bios = new OpenNeoBios();
  const sram = new Uint8Array(0x10000);
  bios.initSramDefaults(sram);

  const gpu = new NeoGpu();
  gpu.loadRoms(rom.sRom, rom.cPairs);
  const apu = new NeoApu();
  apu.loadRoms(rom.mRom, rom.vRom);
  const input = new Input();
  const cheats = new Cheats();

  const cpu = new M68kCpu({ romP: rom.pRom, bios: bios.getBytes(), gpu, apu, input, sram });
  attachLifter(cpu);
  cheats.attachCpu(cpu);
  cpu.onBeforeFrame = (c) => cheats.apply(c);
  cpu.reset();

  let audioNonZeroFrames = 0;
  let startVramHash = 0;
  let movedVramHash = 0;
  const audioTmp = new Float32Array(1024);

  for (let f = 0; f < 950; f++) {
    input.setButton(BUTTON.P1_A, (f >= 60 && f <= 65) || (f >= 420 && f <= 425) || (f >= 520 && f <= 525) || (f >= 620 && f <= 625) || (f >= 820 && f <= 824));
    input.setButton(BUTTON.P1_COIN, f >= 250 && f <= 255);
    input.setButton(BUTTON.P1_START, (f >= 280 && f <= 285) || (f >= 340 && f <= 345));
    input.setButton(BUTTON.P1_RIGHT, f >= 760 && f < 810);
    input.setButton(BUTTON.P1_LEFT, f >= 830 && f < 860);

    if (f === 750) startVramHash = hashU16(gpu.vram);
    if (f === 860) movedVramHash = hashU16(gpu.vram);
    if (f === 870) {
      cheats.godMode = true;
      cheats.infiniteLives = true;
      cheats.maxFirepower = true;
      cheats.remoteDetonator = true;
    }

    cpu.stepFrame();
    apu.drainSamples(audioTmp);
    if (audioTmp.some((s) => s !== 0)) audioNonZeroFrames++;
  }

  const uniqueColors = new Set(gpu.frameBuffer).size;
  const hud = cheats.readHud(cpu);

  // Verify bundled ROMless docs/index.html JS parses cleanly via vm.Script
  const pagesHtml = fs.readFileSync(path.join(REPO_ROOT, "docs", "index.html"), "utf8");
  const m = pagesHtml.match(/<script>\n([\s\S]*?)\n<\/script>\s*<\/body>/);
  if (!m) throw new Error("Could not locate bundled script in docs/index.html");
  new vm.Script(m[1], { filename: "docs/index.html" });

  console.log("=== RetroBomber Headless Verification ===");
  console.log(`BIOS handoff complete (biosMapped=${cpu.biosMapped})`);
  console.log(`Lifted M68k basic blocks: ${cpu.blocks.size}`);
  console.log(`Unimplemented opcodes: ${cpu.unimplementedOpcodes.size}`);
  console.log(`Unresolved jumps: ${cpu.unresolvedJumps.size}`);
  console.log(`Unique framebuffer colors: ${uniqueColors}`);
  console.log(`VRAM sprite/tile hash: 0x${startVramHash.toString(16)} -> 0x${movedVramHash.toString(16)}`);
  console.log(`YM2610/Z80 non-zero audio frames: ${audioNonZeroFrames}`);
  console.log(`Live HUD: inGame=${hud.inGame}, score=${hud.score}, lives=${hud.lives}, stage=${hud.stage}`);
  console.log(`Cheats verified: godMode=${cheats.godMode}, bombs=${cpu.ram[0x15D5]}, flame=${cpu.ram[0x15D6]}, remote=${cpu.ram[0x15D4]}`);
  console.log("ROMless docs/index.html vm.Script check: PASS");

  if (cpu.biosMapped) throw new Error("BIOS did not hand off to cartridge");
  if (cpu.unimplementedOpcodes.size > 0) throw new Error("Unimplemented M68k opcodes detected");
  if (cpu.unresolvedJumps.size > 0) throw new Error("Unresolved M68k jumps detected");
  if (uniqueColors < 16) throw new Error("Insufficient GPU colors rendered");
  if (startVramHash === movedVramHash) throw new Error("VRAM did not update during gameplay");
  if (audioNonZeroFrames === 0) throw new Error("No YM2610 audio output detected");
  if (!hud.inGame || hud.lives < 9 || cpu.ram[0x15D5] < 8) throw new Error("HUD/Cheat verification failed");
}

main().catch((err) => {
  console.error("VERIFICATION FAILED:", err);
  process.exit(1);
});
