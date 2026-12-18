// trace player A4 and field changes over gameplay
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
const ROOT = path.resolve(import.meta.dirname, ".."); const REPO_ROOT = path.resolve(ROOT, "..");
const entries = await parseZipEntries(fs.readFileSync(path.join(REPO_ROOT, "neobombe.zip")));
const rom = extractNeoBombeRomSet(entries); applyRebrand(rom.pRom);
const bios = new OpenNeoBios(); const sram = new Uint8Array(0x10000); bios.initSramDefaults(sram);
const gpu = new NeoGpu(); gpu.loadRoms(rom.sRom, rom.cPairs);
const apu = new NeoApu(); apu.loadRoms(rom.mRom, rom.vRom);
const input = new Input();
const cpu = new M68kCpu({ romP: rom.pRom, bios: bios.getBytes(), gpu, apu, input, sram });
attachLifter(cpu); cpu.reset();
const origLift = cpu.onMissingBlock;
let seenA4 = new Map();
let logged = false;
cpu.onMissingBlock = (c, pc) => {
  const fn = origLift(c, pc);
  if (!logged) {
    // wrap handler block to log A4
    const wrapped = (cc) => { if (cc.pc === 0x135B8 || cc.pc === 0x14F2C || cc.pc === 0x14F90) { const k = cc.pc.toString(16)+":"+(cc.a[4]>>>0).toString(16); seenA4.set(k,(seenA4.get(k)||0)+1); } fn(cc); };
    c.blocks.set(pc, wrapped);
    // also update page cache
    const page = c._blockPages[pc >>> 12]; if (page) page[pc & 0xFFF] = wrapped;
  }
  return fn;
};
let prevFields = null;
for (let f = 0; f < 2000; f++) {
  input.setButton(BUTTON.P1_A, (f >= 60 && f <= 65) || (f >= 420 && f <= 425) || (f >= 520 && f <= 525) || (f >= 620 && f <= 625) || (f >= 820 && f <= 824));
  input.setButton(BUTTON.P1_COIN, f >= 250 && f <= 255);
  input.setButton(BUTTON.P1_START, (f >= 280 && f <= 285) || (f >= 340 && f <= 345));
  input.setButton(BUTTON.P1_RIGHT, f >= 760 && f < 810);
  input.setButton(BUTTON.P1_LEFT, f >= 830 && f < 860);
  // bounce around and drop bombs after 900
  if (f >= 900) {
    input.setButton(BUTTON.P1_UP, (f % 240) < 60);
    input.setButton(BUTTON.P1_DOWN, (f % 240) >= 120 && (f % 240) < 180);
    input.setButton(BUTTON.P1_LEFT, (f % 240) >= 60 && (f % 240) < 120);
    input.setButton(BUTTON.P1_RIGHT, (f % 240) >= 180);
    input.setButton(BUTTON.P1_A, (f % 90) >= 80);
  }
  cpu.stepFrame();
  const fields = Array.from(cpu.ram.slice(0x15D4, 0x15DC));
  const key = fields.join(",");
  if (key !== prevFields) {
    if (f > 600) console.log(`f=${f} pc=${cpu.pc.toString(16)} fields[54..5B]=${fields.map(v=>v.toString(16).padStart(2,"0")).join(" ")} handler=${cpu.read32(0x101580).toString(16)}`);
    prevFields = key;
  }
}
console.log("A4 seen:", [...seenA4.entries()]);
