// Motorola 68000 CPU Core & Neo Geo MVS Memory Bus / Interrupt Dispatcher

export const SR_C = 0x0001;
export const SR_V = 0x0002;
export const SR_Z = 0x0004;
export const SR_N = 0x0008;
export const SR_X = 0x0010;
export const SR_S = 0x2000;

export class M68kCpu {
  constructor({ romP, bios, gpu, apu, input, sram }) {
    this.romP = romP || new Uint8Array(0);
    this.bios = bios || new Uint8Array(0x20000);
    this.gpu = gpu;
    this.apu = apu;
    this.input = input;

    this.ram = new Uint8Array(0x10000);     // $100000-$10FFFF
    this.palRam = new Uint8Array(0x4000);   // 2 banks x 8 KB ($400000-$401FFF)
    this.sram = sram || new Uint8Array(0x10000); // $D00000-$D0FFFF

    this.d = new Int32Array(8);
    this.a = new Int32Array(8);
    this.usp = 0;
    this.ssp = 0x10F300;
    this.pc = 0xC00402;
    this.sr = 0x2700;

    this.cycles = 0;
    this.scanline = 0;
    this.stopped = false;
    this.pendingIrq = 0; // bitmask: bit 1 = L1 (VBlank), bit 2 = L2 (HBlank/Timer), bit 3 = L3

    // Neo Geo latches
    this.biosMapped = true;
    this.brdFix = true;
    this.palBank = 0;
    this.sramLocked = true;
    this.shadow = false;
    this.p2Bank = 0;

    this.vramAddr = 0;
    this.vramMod = 1;
    this.lspcMode = 0x4000;
    this.timerReload = 0;
    this.timerCounter = 0;
    this.timerEnabled = false;
    this.dipSw = 0xFF; // Normal MVS coin-op; bit 6=0 for Free Play

    // Flat basic-block dispatch table
    this.blocks = new Map();
    this._blockPages = new Array(4096);
    this.onMissingBlock = null;
    this.unimplementedOpcodes = new Map();
    this.unresolvedJumps = new Set();

    // Cheat hooks (optional callbacks)
    this.onBeforeFrame = null;
    this.onAfterFrame = null;
  }

  reset() {
    this.d.fill(0);
    this.a.fill(0);
    this.usp = 0;
    this.biosMapped = true;
    this.brdFix = true;
    this.palBank = 0;
    this.sramLocked = true;
    this.shadow = false;
    this.p2Bank = 0;
    this.vramAddr = 0;
    this.vramMod = 1;
    this.lspcMode = 0x4000;
    this.timerReload = 0;
    this.timerCounter = 0;
    this.timerEnabled = false;
    this.pendingIrq = 0;
    this.stopped = false;
    this.cycles = 0;
    this.scanline = 0;

    this.sr = 0x2700;
    this.ssp = this.read32(0x000000) & 0xFFFFFF;
    this.a[7] = this.ssp;
    this.pc = this.read32(0x000004) & 0xFFFFFF;
  }

  setSR(newSr) {
    newSr &= 0xA71F;
    const oldS = (this.sr & SR_S) !== 0;
    const newS = (newSr & SR_S) !== 0;
    if (oldS !== newS) {
      if (oldS) {
        this.ssp = this.a[7];
        this.a[7] = this.usp;
      } else {
        this.usp = this.a[7];
        this.a[7] = this.ssp;
      }
    }
    this.sr = newSr;
  }

  push16(v) {
    this.a[7] = (this.a[7] - 2) | 0;
    this.write16(this.a[7] & 0xFFFFFF, v);
  }

  push32(v) {
    this.a[7] = (this.a[7] - 4) | 0;
    this.write32(this.a[7] & 0xFFFFFF, v);
  }

  pop16() {
    const v = this.read16(this.a[7] & 0xFFFFFF);
    this.a[7] = (this.a[7] + 2) | 0;
    return v;
  }

  pop32() {
    const v = this.read32(this.a[7] & 0xFFFFFF);
    this.a[7] = (this.a[7] + 4) | 0;
    return v;
  }

  raiseIrq(level) {
    this.pendingIrq |= (1 << level);
    this.stopped = false;
  }

  checkInterrupts() {
    if (!this.pendingIrq) return false;
    const mask = (this.sr >> 8) & 7;
    for (let lvl = 7; lvl >= 1; lvl--) {
      if ((this.pendingIrq & (1 << lvl)) && (lvl > mask || lvl === 7)) {
        // Autovector 24 + lvl
        const vecAddr = (24 + lvl) * 4;
        const oldSr = this.sr;
        if (!(oldSr & SR_S)) {
          this.usp = this.a[7];
          this.a[7] = this.ssp;
        }
        this.sr = (oldSr & 0xF8FF) | SR_S | (lvl << 8);
        this.push32(this.pc);
        this.push16(oldSr);
        this.pc = this.read32(vecAddr) & 0xFFFFFF;
        this.cycles += 44;
        return true;
      }
    }
    return false;
  }

  trap(vecNum) {
    const oldSr = this.sr;
    if (!(oldSr & SR_S)) {
      this.usp = this.a[7];
      this.a[7] = this.ssp;
    }
    this.sr = oldSr | SR_S;
    this.push32(this.pc);
    this.push16(oldSr);
    this.pc = this.read32(vecNum * 4) & 0xFFFFFF;
    this.cycles += 34;
  }

  read8(addr) {
    addr &= 0xFFFFFF;
    if (addr < 0x100000) {
      if (addr < 0x80 && this.biosMapped) return this.bios[addr];
      return addr < this.romP.length ? this.romP[addr] : 0xFF;
    }
    if (addr < 0x200000) return this.ram[addr & 0xFFFF];
    if (addr < 0x300000) {
      const off = this.p2Bank + (addr & 0xFFFFF);
      return off < this.romP.length ? this.romP[off] : 0xFF;
    }
    if (addr < 0x400000) return this._readIo8(addr);
    if (addr < 0x402000) return this.palRam[this.palBank * 0x2000 + (addr & 0x1FFF)];
    if (addr >= 0xC00000 && addr < 0xC20000) return this.bios[addr & 0x1FFFF];
    if (addr >= 0xD00000 && addr < 0xD10000) return this.sram[addr & 0xFFFF];
    return 0xFF;
  }

  read16(addr) {
    addr &= 0xFFFFFF;
    if (addr < 0x100000) {
      if (addr < 0x80 && this.biosMapped) {
        return (this.bios[addr] << 8) | this.bios[addr + 1];
      }
      if (addr + 1 < this.romP.length) {
        return (this.romP[addr] << 8) | this.romP[addr + 1];
      }
      return 0xFFFF;
    }
    if (addr < 0x200000) {
      const a = addr & 0xFFFF;
      return (this.ram[a] << 8) | this.ram[(a + 1) & 0xFFFF];
    }
    if (addr < 0x300000) {
      const off = this.p2Bank + (addr & 0xFFFFF);
      return off + 1 < this.romP.length ? (this.romP[off] << 8) | this.romP[off + 1] : 0xFFFF;
    }
    if (addr < 0x400000) return this._readIo16(addr);
    if (addr < 0x402000) {
      const off = this.palBank * 0x2000 + (addr & 0x1FFE);
      return (this.palRam[off] << 8) | this.palRam[off + 1];
    }
    if (addr >= 0xC00000 && addr < 0xC20000) {
      const a = addr & 0x1FFFF;
      return (this.bios[a] << 8) | this.bios[(a + 1) & 0x1FFFF];
    }
    if (addr >= 0xD00000 && addr < 0xD10000) {
      const a = addr & 0xFFFF;
      return (this.sram[a] << 8) | this.sram[(a + 1) & 0xFFFF];
    }
    return 0xFFFF;
  }

  read32(addr) {
    return ((this.read16(addr) << 16) | this.read16(addr + 2)) >>> 0;
  }

  write8(addr, val) {
    addr &= 0xFFFFFF;
    val &= 0xFF;
    if (addr >= 0x100000 && addr < 0x200000) {
      this.ram[addr & 0xFFFF] = val;
      return;
    }
    if (addr >= 0x300000 && addr < 0x400000) {
      this._writeIo8(addr, val);
      return;
    }
    if (addr >= 0x400000 && addr < 0x402000) {
      this.palRam[this.palBank * 0x2000 + (addr & 0x1FFF)] = val;
      return;
    }
    if (addr >= 0xD00000 && addr < 0xD10000) {
      if (!this.sramLocked) this.sram[addr & 0xFFFF] = val;
    }
  }

  write16(addr, val) {
    addr &= 0xFFFFFF;
    val &= 0xFFFF;
    if (addr >= 0x100000 && addr < 0x200000) {
      const a = addr & 0xFFFF;
      this.ram[a] = (val >> 8) & 0xFF;
      this.ram[(a + 1) & 0xFFFF] = val & 0xFF;
      return;
    }
    if (addr >= 0x300000 && addr < 0x400000) {
      this._writeIo16(addr, val);
      return;
    }
    if (addr >= 0x400000 && addr < 0x402000) {
      const off = this.palBank * 0x2000 + (addr & 0x1FFE);
      this.palRam[off] = (val >> 8) & 0xFF;
      this.palRam[off + 1] = val & 0xFF;
      return;
    }
    if (addr >= 0xD00000 && addr < 0xD10000) {
      if (!this.sramLocked) {
        const a = addr & 0xFFFF;
        this.sram[a] = (val >> 8) & 0xFF;
        this.sram[(a + 1) & 0xFFFF] = val & 0xFF;
      }
    }
  }

  write32(addr, val) {
    this.write16(addr, (val >>> 16) & 0xFFFF);
    this.write16(addr + 2, val & 0xFFFF);
  }

  _readIo8(addr) {
    const hi = addr & 0xFE0000;
    if (hi === 0x300000) {
      if ((addr & 0xFF) === 0x01) return this.dipSw;
      if ((addr & 0xFF) === 0x81) return 0xFF; // Test switch
      return this.input ? this.input.readP1Cnt() : 0xFF;
    }
    if (hi === 0x320000) {
      if ((addr & 1) === 0) return this.apu ? this.apu.readM68kReply() : 0x01;
      return this.input ? this.input.readStatusA() : 0xFF;
    }
    if (hi === 0x340000) return this.input ? this.input.readP2Cnt() : 0xFF;
    if (hi === 0x380000) return this.input ? this.input.readStatusB() : 0x3F;
    if (hi === 0x3C0000) {
      const w = this._readIo16(addr & ~1);
      return (addr & 1) ? (w & 0xFF) : ((w >> 8) & 0xFF);
    }
    return 0xFF;
  }

  _readIo16(addr) {
    const hi = addr & 0xFE0000;
    if (hi === 0x3C0000) {
      const reg = addr & 0x0E;
      if (reg === 0x00) return this.vramAddr;
      if (reg === 0x02) return this.gpu.vram[this.vramAddr];
      if (reg === 0x04) return this.vramMod & 0xFFFF;
      if (reg === 0x06) {
        const raster = (0xF8 + this.scanline) & 0x1FF;
        return (raster << 7) | (this.gpu.autoAnimTimer & 7);
      }
      return 0;
    }
    return (this._readIo8(addr) << 8) | this._readIo8(addr + 1);
  }

  _writeIo8(addr, val) {
    const hi = addr & 0xFE0000;
    if (hi === 0x320000 && (addr & 1) === 0) {
      if (this.apu) this.apu.writeM68kCmd(val);
      return;
    }
    if (hi === 0x3A0000) {
      this._writeSystemLatch(addr & 0x1F);
      return;
    }
    if (hi === 0x3C0000) {
      this._writeIo16(addr & ~1, (val << 8) | val);
    }
  }

  _writeIo16(addr, val) {
    const hi = addr & 0xFE0000;
    if (hi === 0x320000) {
      if (this.apu) this.apu.writeM68kCmd((val >> 8) & 0xFF);
      return;
    }
    if (hi === 0x3A0000) {
      this._writeSystemLatch(addr & 0x1F);
      return;
    }
    if (hi === 0x3C0000) {
      const reg = addr & 0x0E;
      if (reg === 0x00) {
        this.vramAddr = val & 0xFFFF;
      } else if (reg === 0x02) {
        this.gpu.vram[this.vramAddr] = val & 0xFFFF;
        this.vramAddr = (this.vramAddr + this.vramMod) & 0xFFFF;
      } else if (reg === 0x04) {
        this.vramMod = (val << 16) >> 16;
      } else if (reg === 0x06) {
        this.lspcMode = val;
        this.gpu.autoAnimSpeed = (val >> 8) & 0xFF;
        this.timerEnabled = (val & 0x10) !== 0;
      } else if (reg === 0x08) {
        this.timerReload = ((val & 0xFFFF) << 16) | (this.timerReload & 0xFFFF);
      } else if (reg === 0x0A) {
        this.timerReload = (this.timerReload & 0xFFFF0000) | (val & 0xFFFF);
        this.timerCounter = this.timerReload;
      } else if (reg === 0x0C) {
        if (val & 4) this.pendingIrq &= ~(1 << 1);
        if (val & 2) this.pendingIrq &= ~(1 << 2);
        if (val & 1) this.pendingIrq &= ~(1 << 3);
      } else if (reg === 0x0E) {
        this.timerEnabled = false;
      }
    }
  }

  _writeSystemLatch(off) {
    switch (off & 0x1E) {
      case 0x00: this.shadow = false; break;
      case 0x10: this.shadow = true; break;
      case 0x02: this.biosMapped = true; break;
      case 0x12: this.biosMapped = false; break;
      case 0x0A: this.brdFix = true; break;
      case 0x1A: this.brdFix = false; break;
      case 0x0C: this.sramLocked = true; break;
      case 0x1C: this.sramLocked = false; break;
      case 0x0E: this.palBank = 1; break;
      case 0x1E: this.palBank = 0; break;
    }
  }

  // Execute one 60 Hz Neo Geo frame (264 scanlines x 760 M68k cycles = ~200,640 cycles)
  stepFrame() {
    if (this.onBeforeFrame) this.onBeforeFrame(this);

    const CYCLES_PER_LINE = 760; // ~12 MHz / (60 * 264)
    const VBLANK_LINE = 248;
    const TOTAL_LINES = 264;

    for (let line = 0; line < TOTAL_LINES; line++) {
      this.scanline = line;
      if (line === VBLANK_LINE) {
        this.raiseIrq(1); // Level 1 = VBlank
      }
      const target = this.cycles + CYCLES_PER_LINE;
      let guard = 0;
      while (this.cycles < target && guard++ < 4000) {
        this.checkInterrupts();
        if (this.stopped) {
          this.cycles = target;
          break;
        }
        const entry = this.pc & 0xFFFFFF;
        const pageIdx = entry >>> 12;
        let page = this._blockPages[pageIdx];
        let blk = page ? page[entry & 0xFFF] : undefined;
        if (!blk) {
          blk = this.blocks.get(entry);
          if (!blk && this.onMissingBlock) {
            blk = this.onMissingBlock(this, entry);
          }
          if (blk) {
            if (!page) {
              page = new Array(4096);
              this._blockPages[pageIdx] = page;
            }
            page[entry & 0xFFF] = blk;
          }
        }
        if (!blk) {
          this.unresolvedJumps.add(entry);
          this.cycles = target;
          break;
        }
        blk(this);
      }
      if (this.apu) this.apu.stepScanline(CYCLES_PER_LINE);
    }

    this.gpu.renderFrame(this.palRam, this.palBank);
    if (this.onAfterFrame) this.onAfterFrame(this);
  }
}
