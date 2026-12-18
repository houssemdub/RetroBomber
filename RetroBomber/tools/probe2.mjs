import fs from "node:fs";
import path from "node:path";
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
const entries = await parseZipEntries(fs.readFileSync(path.join(REPO_ROOT, "neobombe.zip")));
const rom = extractNeoBombeRomSet(entries);
applyRebrand(rom.pRom);
const bios = new OpenNeoBios();
const sram = new Uint8Array(0x10000);
bios.initSramDefaults(sram);
const gpu = new NeoGpu(); gpu.loadRoms(rom.sRom, rom.cPairs);
const apu = new NeoApu(); apu.loadRoms(rom.mRom, rom.vRom);
const input = new Input(); const cheats = new Cheats();
const cpu = new M68kCpu({ romP: rom.pRom, bios: bios.getBytes(), gpu, apu, input, sram });
attachLifter(cpu); cheats.attachCpu(cpu); cpu.reset();
let prev = new Uint8Array(cpu.ram);
for (let f = 0; f < 2400; f++) {
  input.setButton(BUTTON.P1_A, f >= 60 && f <= 65 || f >= 420 && f <= 425 || f >= 520 && f <= 525 || f >= 620 && f <= 625 || f >= 820 && f <= 824 || f >= 1100 && f <= 1105 || f >= 1200 && f <= 1205 || f >= 1300 && f <= 1305);
  input.setButton(BUTTON.P1_COIN, f >= 250 && f <= 255);
  input.setButton(BUTTON.P1_START, f >= 280 && f <= 285 || f >= 340 && f <= 345 || f >= 1000 && f <= 1005);
  input.setButton(BUTTON.P1_RIGHT, (f >= 760 && f < 810) || (f >= 1400 && f < 1500));
  input.setButton(BUTTON.P1_LEFT, (f >= 830 && f < 860) || (f >= 1550 && f < 1650));
  input.setButton(BUTTON.P1_UP, f >= 1700 && f < 1800);
  input.setButton(BUTTON.P1_DOWN, f >= 1850 && f < 1950);
  cpu.stepFrame();
  if (f % 100 === 0) {
    const inG = cheats.isInGame(cpu);
    const ptr = cpu.read32(0x101580);
    console.log(`f=${f} pc=${cpu.pc.toString(16)} fdaf=${cpu.ram[0xFDAF]} e2f8=${cpu.ram[0xE2F8]} ptr101580=${ptr.toString(16)} E2F1=${cpu.ram[0xE2F1]} inGame=${inG} hud=${JSON.stringify(cheats.readHud(cpu))}`);
  }
}
