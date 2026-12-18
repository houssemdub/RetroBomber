import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { parseZipEntries, extractNeoBombeRomSet } from "../src/rom/zip_loader.js";
import { OpenNeoBios } from "../src/bios/open_bios.js";
import { NeoGpu } from "../src/gpu/gpu.js";
import { NeoApu } from "../src/audio/apu.js";
import { Input, BUTTON } from "../src/input/input.js";
import { M68kCpu } from "../src/cpu/cpu.js";
import { attachLifter } from "../src/cpu/lifter.js";
import { applyRebrand } from "../src/rebrand/rebrand.js";
import { Cheats } from "../src/cheats/cheats.js";
const ROOT = path.resolve(import.meta.dirname, ".."); const REPO_ROOT = path.resolve(ROOT, "..");
const entries = await parseZipEntries(fs.readFileSync(path.join(REPO_ROOT, "neobombe.zip")));
const rom = extractNeoBombeRomSet(entries); applyRebrand(rom.pRom);
const bios = new OpenNeoBios(); const sram = new Uint8Array(0x10000); bios.initSramDefaults(sram);
const gpu = new NeoGpu(); gpu.loadRoms(rom.sRom, rom.cPairs);
const apu = new NeoApu(); apu.loadRoms(rom.mRom, rom.vRom);
const input = new Input(); const cheats = new Cheats();
const cpu = new M68kCpu({ romP: rom.pRom, bios: bios.getBytes(), gpu, apu, input, sram });
attachLifter(cpu); cheats.attachCpu(cpu); cpu.onBeforeFrame = (c) => cheats.apply(c); cpu.reset();
function png(w,h,rgba){
  const raw=Buffer.alloc((w*4+1)*h);
  for(let y=0;y<h;y++){ raw[y*(w*4+1)]=0; Buffer.from(rgba.buffer, rgba.byteOffset+y*w*4, w*4).copy(raw, y*(w*4+1)+1); }
  const crc=(b)=>{let c=~0;for(const x of b){c^=x;for(let k=0;k<8;k++)c=(c>>>1)^(0xEDB88320&-(c&1));}return ~c>>>0;};
  const chunk=(t,d)=>{const len=Buffer.alloc(4);len.writeUInt32BE(d.length);const td=Buffer.concat([Buffer.from(t),d]);const c=Buffer.alloc(4);c.writeUInt32BE(crc(td));return Buffer.concat([len,td,c]);};
  const ihdr=Buffer.alloc(13); ihdr.writeUInt32BE(w,0); ihdr.writeUInt32BE(h,4); ihdr[8]=8; ihdr[9]=6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',zlib.deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
function save(name){ const fb=gpu.frameBuffer; const rgba=new Uint8Array(320*224*4); for(let i=0;i<fb.length;i++){const v=fb[i]; rgba[i*4]=v&255; rgba[i*4+1]=(v>>8)&255; rgba[i*4+2]=(v>>16)&255; rgba[i*4+3]=255;} fs.writeFileSync(name, png(320,224,rgba)); }
const total = parseInt(process.argv[2] || "950");
for (let f=0; f<total; f++) {
  input.setButton(BUTTON.P1_A, (f >= 60 && f <= 65) || (f >= 420 && f <= 425) || (f >= 520 && f <= 525) || (f >= 620 && f <= 625) || (f >= 820 && f <= 824));
  input.setButton(BUTTON.P1_COIN, f >= 250 && f <= 255);
  input.setButton(BUTTON.P1_START, (f >= 280 && f <= 285) || (f >= 340 && f <= 345));
  input.setButton(BUTTON.P1_RIGHT, f >= 760 && f < 810);
  input.setButton(BUTTON.P1_LEFT, f >= 830 && f < 860);
  cpu.stepFrame();
  if (f===400||f===700||f===940) save(`tools/shot_${f}.png`);
}
console.log("saved");
