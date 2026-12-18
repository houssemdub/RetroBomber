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
const gpu = new NeoGpu();
gpu.loadRoms(rom.sRom, rom.cPairs);
const apu = new NeoApu();
apu.loadRoms(rom.mRom, rom.vRom);
const input = new Input();
const cheats = new Cheats();
const cpu = new M68kCpu({ romP: rom.pRom, bios: bios.getBytes(), gpu, apu, input, sram });
attachLifter(cpu);
cheats.attachCpu(cpu);
cpu.reset();
const audioTmp = new Float32Array(1024);

function u8(a){return cpu.ram[a & 0xFFFF];}
const watch = [0x15D4,0x15D5,0x15D6,0x15D7,0x15D8,0x15D9,0x15DA,0x15DB,0xE2F1,0xE2F8,0xFDAF];

let prev = new Uint8Array(cpu.ram);
let changes = new Map();
for (let f = 0; f < 1200; f++) {
  input.setButton(BUTTON.P1_A, (f >= 60 && f <= 65) || (f >= 420 && f <= 425) || (f >= 520 && f <= 525) || (f >= 620 && f <= 625) || (f >= 820 && f <= 824));
  input.setButton(BUTTON.P1_COIN, f >= 250 && f <= 255);
  input.setButton(BUTTON.P1_START, (f >= 280 && f <= 285) || (f >= 340 && f <= 345));
  input.setButton(BUTTON.P1_RIGHT, f >= 760 && f < 810);
  input.setButton(BUTTON.P1_LEFT, f >= 830 && f < 860);
  cpu.stepFrame();
  for (let a = 0; a < 0x10000; a++) {
    if (cpu.ram[a] !== prev[a]) {
      changes.set(a, (changes.get(a) || 0) + 1);
      prev[a] = cpu.ram[a];
    }
  }
  if (f % 100 === 0 || f === 1199) {
    const s = watch.map(a => `${a.toString(16)}:${u8(a)}`).join(" ");
    console.log(`f=${f} pc=${cpu.pc.toString(16)} ${s} blocks=${cpu.blocks.size}`);
  }
}
const top = [...changes.entries()].sort((a,b)=>b[1]-a[1]).slice(0, 80);
console.log("Top changing RAM addresses:");
console.log(top.map(([a,c])=>`${(0x100000+a).toString(16)}(${a.toString(16)}):${c}`).join(" "));
// dump 0x15C0..0x1600
console.log("RAM 15C0-1600:", Array.from(cpu.ram.slice(0x15C0,0x1600)).map(v=>v.toString(16).padStart(2,"0")).join(" "));
console.log("RAM E2E0-E310:", Array.from(cpu.ram.slice(0xE2E0,0xE310)).map(v=>v.toString(16).padStart(2,"0")).join(" "));
console.log("RAM FDA0-FDB8:", Array.from(cpu.ram.slice(0xFDA0,0xFDB8)).map(v=>v.toString(16).padStart(2,"0")).join(" "));
