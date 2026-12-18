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
function hx(a,n){return Array.from(cpu.ram.slice(a,a+n)).map(v=>v.toString(16).padStart(2,"0")).join(" ");}
for (let f=0; f<1000; f++) {
  input.setButton(BUTTON.P1_A, (f >= 60 && f <= 65) || (f >= 420 && f <= 425) || (f >= 520 && f <= 525) || (f >= 620 && f <= 625) || (f >= 820 && f <= 824));
  input.setButton(BUTTON.P1_COIN, f >= 250 && f <= 255);
  input.setButton(BUTTON.P1_START, (f >= 280 && f <= 285) || (f >= 340 && f <= 345));
  input.setButton(BUTTON.P1_RIGHT, f >= 760 && f < 810);
  input.setButton(BUTTON.P1_LEFT, f >= 830 && f < 860);
  cpu.stepFrame();
  if (f%50===0 || f===999) {
    console.log(`f=${f} 449E=${cpu.ram[0x449E]} 449E..44B0=${hx(0x449E,0x14)} 4440+58=${cpu.ram[0x4498]} 44B2=${hx(0x44B2,2)} 00E0=${hx(0xE0,2)} 15D4=${hx(0x15D4,8)} ptr101580=${cpu.read32(0x101580).toString(16)}`);
  }
}
// wrap handler blocks now
function wrap(addr, name){
  const orig = cpu.blocks.get(addr);
  if (!orig) { console.log("no block", addr.toString(16)); return; }
  const w = (c) => { console.log(`HIT ${name} a4=${(c.a[4]>>>0).toString(16)} a5=${(c.a[5]>>>0).toString(16)} sp=${(c.a[7]>>>0).toString(16)}`); orig(c); };
  cpu.blocks.set(addr, w);
  const p = cpu._blockPages[addr>>>12]; if (p) p[addr & 0xFFF] = w;
}
// find the real player base from A4 when executing 0x135B8
let hits=0;
const origBlock = cpu.blocks.get(0x135B8);
cpu.blocks.set(0x135B8, (c)=>{ if(hits++<5) console.log("135B8 A4=", (c.a[4]>>>0).toString(16), "a[4]=",c.a[4]); origBlock(c); });
{ const p=cpu._blockPages[0x135B8>>>12]; if(p) p[0x135B8&0xFFF]=cpu.blocks.get(0x135B8); }
for (let f=0; f<30; f++){ input.setButton(BUTTON.P1_RIGHT, f<15); cpu.stepFrame(); }
