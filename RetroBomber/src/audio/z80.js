// Zilog Z80 CPU Core for Neo Geo M1 Sound Driver ($0000-$7FFF fixed, banked $8000-$F7FF, 2KB RAM $F800-$FFFF)

const PARITY = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let p = 0;
  for (let b = 0; b < 8; b++) if (i & (1 << b)) p ^= 1;
  PARITY[i] = p ? 0 : 4;
}

export class Z80Cpu {
  constructor(mRom, ym, onReply) {
    this.mRom = mRom || new Uint8Array(0);
    this.ram = new Uint8Array(0x800);
    this.ym = ym;
    this.onReply = onReply || (() => {});

    // Neo Geo Z80 banks (in ROM bytes)
    this.bank16k = 0x08000; // $8000-$BFFF (port 0x0B)
    this.bank8k = 0x10000;  // $C000-$DFFF (port 0x0A)
    this.bank4k = 0x18000;  // $E000-$EFFF (port 0x09)
    this.bank2k = 0x1E000;  // $F000-$F7FF (port 0x08)

    this.nmiEnabled = true;
    this.nmiPending = false;
    this.soundCmd = 0;

    this.reset();
  }

  reset() {
    this.a = 0; this.f = 0;
    this.b = 0; this.c = 0;
    this.d = 0; this.e = 0;
    this.h = 0; this.l = 0;
    this.a2 = 0; this.f2 = 0;
    this.b2 = 0; this.c2 = 0;
    this.d2 = 0; this.e2 = 0;
    this.h2 = 0; this.l2 = 0;
    this.ix = 0xFFFF; this.iy = 0xFFFF;
    this.sp = 0xFFFF; this.pc = 0;
    this.i = 0; this.r = 0;
    this.iff1 = false; this.iff2 = false; this.im = 0;
    this.halted = false;
    this.nmiEnabled = true;
    this.nmiPending = false;
    this.bank16k = 0x08000;
    this.bank8k = 0x10000;
    this.bank4k = 0x18000;
    this.bank2k = 0x1E000;
  }

  read8(addr) {
    addr &= 0xFFFF;
    const len = this.mRom.length;
    if (!len) return 0xFF;
    if (addr < 0x8000) return this.mRom[addr % len];
    if (addr < 0xC000) return this.mRom[(this.bank16k + (addr & 0x3FFF)) % len];
    if (addr < 0xE000) return this.mRom[(this.bank8k + (addr & 0x1FFF)) % len];
    if (addr < 0xF000) return this.mRom[(this.bank4k + (addr & 0x0FFF)) % len];
    if (addr < 0xF800) return this.mRom[(this.bank2k + (addr & 0x07FF)) % len];
    return this.ram[addr & 0x7FF];
  }

  write8(addr, val) {
    addr &= 0xFFFF;
    if (addr >= 0xF800) this.ram[addr & 0x7FF] = val & 0xFF;
  }

  read16(addr) { return this.read8(addr) | (this.read8(addr + 1) << 8); }

  push16(v) {
    this.sp = (this.sp - 1) & 0xFFFF; this.write8(this.sp, (v >> 8) & 0xFF);
    this.sp = (this.sp - 1) & 0xFFFF; this.write8(this.sp, v & 0xFF);
  }

  pop16() {
    const lo = this.read8(this.sp); this.sp = (this.sp + 1) & 0xFFFF;
    const hi = this.read8(this.sp); this.sp = (this.sp + 1) & 0xFFFF;
    return lo | (hi << 8);
  }

  inPort(port) {
    const p = port & 0xFF;
    const hi = (port >> 8) & 0xFF;
    if (p === 0x00) { this.nmiPending = false; return this.soundCmd; }
    if (p === 0x04) return this.ym.readStatus0();
    if (p === 0x06) return this.ym.readStatus1();
    if (p === 0x08) this.bank2k = hi * 0x0800;
    else if (p === 0x09) this.bank4k = hi * 0x1000;
    else if (p === 0x0A) this.bank8k = hi * 0x2000;
    else if (p === 0x0B) this.bank16k = hi * 0x4000;
    return 0xFF;
  }

  outPort(port, val) {
    const p = port & 0xFF;
    if (p === 0x04) this.ym.writeAddrA(val);
    else if (p === 0x05) this.ym.writeDataA(val);
    else if (p === 0x06) this.ym.writeAddrB(val);
    else if (p === 0x07) this.ym.writeDataB(val);
    else if (p === 0x0C) this.onReply(val & 0xFF);
    else if (p === 0x08) this.nmiEnabled = true;
    else if (p === 0x18) this.nmiEnabled = false;
  }

  fetch8() { const v = this.read8(this.pc); this.pc = (this.pc + 1) & 0xFFFF; return v; }
  fetch16() { const lo = this.fetch8(); return lo | (this.fetch8() << 8); }
  fetchS8() { const v = this.fetch8(); return v >= 0x80 ? v - 256 : v; }

  get bc() { return (this.b << 8) | this.c; }
  set bc(v) { this.b = (v >> 8) & 0xFF; this.c = v & 0xFF; }
  get de() { return (this.d << 8) | this.e; }
  set de(v) { this.d = (v >> 8) & 0xFF; this.e = v & 0xFF; }
  get hl() { return (this.h << 8) | this.l; }
  set hl(v) { this.h = (v >> 8) & 0xFF; this.l = v & 0xFF; }

  _getR(r, hlAddr) {
    switch (r) {
      case 0: return this.b; case 1: return this.c;
      case 2: return this.d; case 3: return this.e;
      case 4: return this.h; case 5: return this.l;
      case 6: return this.read8(hlAddr); case 7: return this.a;
    }
    return 0;
  }

  _setR(r, v, hlAddr) {
    v &= 0xFF;
    switch (r) {
      case 0: this.b = v; break; case 1: this.c = v; break;
      case 2: this.d = v; break; case 3: this.e = v; break;
      case 4: this.h = v; break; case 5: this.l = v; break;
      case 6: this.write8(hlAddr, v); break; case 7: this.a = v; break;
    }
  }

  _cond(cc) {
    switch (cc) {
      case 0: return (this.f & 0x40) === 0; // NZ
      case 1: return (this.f & 0x40) !== 0; // Z
      case 2: return (this.f & 0x01) === 0; // NC
      case 3: return (this.f & 0x01) !== 0; // C
      case 4: return (this.f & 0x04) === 0; // PO
      case 5: return (this.f & 0x04) !== 0; // PE
      case 6: return (this.f & 0x80) === 0; // P
      case 7: return (this.f & 0x80) !== 0; // M
    }
    return false;
  }

  _add8(v, carry = 0) {
    const r = this.a + v + carry;
    const c = r > 0xFF ? 1 : 0;
    const h = ((this.a & 0xF) + (v & 0xF) + carry) > 0xF ? 0x10 : 0;
    const pv = ((~(this.a ^ v) & (this.a ^ r)) & 0x80) ? 4 : 0;
    this.a = r & 0xFF;
    this.f = (this.a & 0x80) | (this.a === 0 ? 0x40 : 0) | h | pv | c;
  }

  _sub8(v, carry = 0, writeA = true) {
    const r = this.a - v - carry;
    const c = r < 0 ? 1 : 0;
    const h = ((this.a & 0xF) - (v & 0xF) - carry) < 0 ? 0x10 : 0;
    const pv = (((this.a ^ v) & (this.a ^ r)) & 0x80) ? 4 : 0;
    const res = r & 0xFF;
    if (writeA) this.a = res;
    this.f = (res & 0x80) | (res === 0 ? 0x40 : 0) | h | pv | 2 | c;
  }

  _alu(op, v) {
    if (op === 0) this._add8(v, 0);
    else if (op === 1) this._add8(v, this.f & 1);
    else if (op === 2) this._sub8(v, 0, true);
    else if (op === 3) this._sub8(v, this.f & 1, true);
    else if (op === 4) { this.a &= v; this.f = (this.a & 0x80) | (this.a === 0 ? 0x40 : 0) | 0x10 | PARITY[this.a]; }
    else if (op === 5) { this.a ^= v; this.f = (this.a & 0x80) | (this.a === 0 ? 0x40 : 0) | PARITY[this.a]; }
    else if (op === 6) { this.a |= v; this.f = (this.a & 0x80) | (this.a === 0 ? 0x40 : 0) | PARITY[this.a]; }
    else if (op === 7) this._sub8(v, 0, false);
  }

  _inc8(v) {
    const r = (v + 1) & 0xFF;
    this.f = (this.f & 1) | (r & 0x80) | (r === 0 ? 0x40 : 0) | ((v & 0xF) === 0xF ? 0x10 : 0) | (v === 0x7F ? 4 : 0);
    return r;
  }

  _dec8(v) {
    const r = (v - 1) & 0xFF;
    this.f = (this.f & 1) | (r & 0x80) | (r === 0 ? 0x40 : 0) | ((v & 0xF) === 0 ? 0x10 : 0) | (v === 0x80 ? 4 : 0) | 2;
    return r;
  }

  step() {
    if (this.nmiPending && this.nmiEnabled) {
      this.nmiPending = false;
      this.halted = false;
      this.iff1 = false;
      this.push16(this.pc);
      this.pc = 0x0066;
      return 11;
    }
    if (this.iff1 && this.ym.irqPending) {
      this.halted = false;
      this.iff1 = false;
      this.iff2 = false;
      this.push16(this.pc);
      this.pc = 0x0038;
      return 13;
    }
    if (this.halted) return 4;

    const op = this.fetch8();
    return this._exec(op, this.hl, false);
  }

  _exec(op, idxAddr, isIdx) {
    if (op === 0x00) return 4; // NOP
    if (op === 0x76) { this.halted = true; return 4; }
    if (op === 0xF3) { this.iff1 = this.iff2 = false; return 4; }
    if (op === 0xFB) { this.iff1 = this.iff2 = true; return 4; }

    // LD r,r'
    if (op >= 0x40 && op <= 0x7F) {
      const dst = (op >> 3) & 7;
      const src = op & 7;
      this._setR(dst, this._getR(src, idxAddr), idxAddr);
      return (dst === 6 || src === 6) ? 7 : 4;
    }
    // ALU A,r
    if (op >= 0x80 && op <= 0xBF) {
      this._alu((op >> 3) & 7, this._getR(op & 7, idxAddr));
      return (op & 7) === 6 ? 7 : 4;
    }
    // ALU A,n
    if ((op & 0xC7) === 0xC6) {
      this._alu((op >> 3) & 7, this.fetch8());
      return 7;
    }
    // LD r,n
    if ((op & 0xC7) === 0x06) {
      this._setR((op >> 3) & 7, this.fetch8(), idxAddr);
      return 7;
    }
    // INC r / DEC r
    if ((op & 0xC7) === 0x04) {
      const r = (op >> 3) & 7;
      this._setR(r, this._inc8(this._getR(r, idxAddr)), idxAddr);
      return 4;
    }
    if ((op & 0xC7) === 0x05) {
      const r = (op >> 3) & 7;
      this._setR(r, this._dec8(this._getR(r, idxAddr)), idxAddr);
      return 4;
    }

    // 16-bit loads & ops
    if ((op & 0xCF) === 0x01) {
      const v = this.fetch16();
      const rp = (op >> 4) & 3;
      if (rp === 0) this.bc = v;
      else if (rp === 1) this.de = v;
      else if (rp === 2) { if (isIdx) return v; this.hl = v; }
      else this.sp = v;
      return 10;
    }
    if ((op & 0xCF) === 0x03) {
      const rp = (op >> 4) & 3;
      if (rp === 0) this.bc = (this.bc + 1) & 0xFFFF;
      else if (rp === 1) this.de = (this.de + 1) & 0xFFFF;
      else if (rp === 2) this.hl = (this.hl + 1) & 0xFFFF;
      else this.sp = (this.sp + 1) & 0xFFFF;
      return 6;
    }
    if ((op & 0xCF) === 0x0B) {
      const rp = (op >> 4) & 3;
      if (rp === 0) this.bc = (this.bc - 1) & 0xFFFF;
      else if (rp === 1) this.de = (this.de - 1) & 0xFFFF;
      else if (rp === 2) this.hl = (this.hl - 1) & 0xFFFF;
      else this.sp = (this.sp - 1) & 0xFFFF;
      return 6;
    }
    if ((op & 0xCF) === 0x09) {
      const rp = (op >> 4) & 3;
      const val = rp === 0 ? this.bc : (rp === 1 ? this.de : (rp === 2 ? idxAddr : this.sp));
      const r = idxAddr + val;
      this.f = (this.f & 0xC4) | (r > 0xFFFF ? 1 : 0);
      if (!isIdx) this.hl = r & 0xFFFF;
      return 11;
    }

    // PUSH / POP
    if ((op & 0xCF) === 0xC5) {
      const rp = (op >> 4) & 3;
      const v = rp === 0 ? this.bc : (rp === 1 ? this.de : (rp === 2 ? idxAddr : ((this.a << 8) | this.f)));
      this.push16(v);
      return 11;
    }
    if ((op & 0xCF) === 0xC1) {
      const v = this.pop16();
      const rp = (op >> 4) & 3;
      if (rp === 0) this.bc = v;
      else if (rp === 1) this.de = v;
      else if (rp === 2) { if (!isIdx) this.hl = v; }
      else { this.a = (v >> 8) & 0xFF; this.f = v & 0xFF; }
      return 10;
    }

    // Jumps, Calls, Returns
    if (op === 0xC3) { this.pc = this.fetch16(); return 10; }
    if ((op & 0xC7) === 0xC2) { const a = this.fetch16(); if (this._cond((op >> 3) & 7)) this.pc = a; return 10; }
    if (op === 0x18) { const d = this.fetchS8(); this.pc = (this.pc + d) & 0xFFFF; return 12; }
    if (op === 0x20 || op === 0x28 || op === 0x30 || op === 0x38) {
      const d = this.fetchS8();
      if (this._cond((op >> 3) & 3)) { this.pc = (this.pc + d) & 0xFFFF; return 12; }
      return 7;
    }
    if (op === 0x10) {
      const d = this.fetchS8();
      this.b = (this.b - 1) & 0xFF;
      if (this.b !== 0) { this.pc = (this.pc + d) & 0xFFFF; return 13; }
      return 8;
    }
    if (op === 0xCD) { const a = this.fetch16(); this.push16(this.pc); this.pc = a; return 17; }
    if ((op & 0xC7) === 0xC4) { const a = this.fetch16(); if (this._cond((op >> 3) & 7)) { this.push16(this.pc); this.pc = a; return 17; } return 10; }
    if (op === 0xC9) { this.pc = this.pop16(); return 10; }
    if ((op & 0xC7) === 0xC0) { if (this._cond((op >> 3) & 7)) { this.pc = this.pop16(); return 11; } return 5; }
    if (op === 0xE9) { this.pc = idxAddr; return 4; }
    if ((op & 0xC7) === 0xC7) { this.push16(this.pc); this.pc = op & 0x38; return 11; }

    // Common miscellaneous
    if (op === 0x02) { this.write8(this.bc, this.a); return 7; }
    if (op === 0x0A) { this.a = this.read8(this.bc); return 7; }
    if (op === 0x12) { this.write8(this.de, this.a); return 7; }
    if (op === 0x1A) { this.a = this.read8(this.de); return 7; }
    if (op === 0x22) { const a = this.fetch16(); this.write8(a, idxAddr & 0xFF); this.write8(a + 1, (idxAddr >> 8) & 0xFF); return 16; }
    if (op === 0x2A) { const a = this.fetch16(); this.hl = this.read16(a); return 16; }
    if (op === 0x32) { this.write8(this.fetch16(), this.a); return 13; }
    if (op === 0x3A) { this.a = this.read8(this.fetch16()); return 13; }
    if (op === 0x07) { const c = (this.a >> 7) & 1; this.a = ((this.a << 1) | c) & 0xFF; this.f = (this.f & 0xEC) | c; return 4; }
    if (op === 0x0F) { const c = this.a & 1; this.a = ((this.a >> 1) | (c << 7)) & 0xFF; this.f = (this.f & 0xEC) | c; return 4; }
    if (op === 0x17) { const c = (this.a >> 7) & 1; this.a = ((this.a << 1) | (this.f & 1)) & 0xFF; this.f = (this.f & 0xEC) | c; return 4; }
    if (op === 0x1F) { const c = this.a & 1; this.a = ((this.a >> 1) | ((this.f & 1) << 7)) & 0xFF; this.f = (this.f & 0xEC) | c; return 4; }
    if (op === 0x2F) { this.a ^= 0xFF; this.f |= 0x12; return 4; }
    if (op === 0x37) { this.f = (this.f & 0xC4) | 1; return 4; }
    if (op === 0x3F) { this.f = (this.f & 0xC4) | ((this.f & 1) ? 0x10 : 1); return 4; }
    if (op === 0x08) { let t = this.a; this.a = this.a2; this.a2 = t; t = this.f; this.f = this.f2; this.f2 = t; return 4; }
    if (op === 0xD9) {
      let t = this.b; this.b = this.b2; this.b2 = t; t = this.c; this.c = this.c2; this.c2 = t;
      t = this.d; this.d = this.d2; this.d2 = t; t = this.e; this.e = this.e2; this.e2 = t;
      t = this.h; this.h = this.h2; this.h2 = t; t = this.l; this.l = this.l2; this.l2 = t;
      return 4;
    }
    if (op === 0xEB) { const t = this.de; this.de = this.hl; this.hl = t; return 4; }
    if (op === 0xE3) { const v = this.pop16(); this.push16(this.hl); this.hl = v; return 19; }
    if (op === 0xF9) { this.sp = idxAddr; return 6; }
    if (op === 0xDB) { this.a = this.inPort((this.a << 8) | this.fetch8()); return 11; }
    if (op === 0xD3) { this.outPort((this.a << 8) | this.fetch8(), this.a); return 11; }

    // Prefixes: CB, ED, DD, FD
    if (op === 0xCB) return this._execCB(idxAddr);
    if (op === 0xED) return this._execED();
    if (op === 0xDD || op === 0xFD) return this._execIdx(op === 0xDD);
    return 4;
  }

  _execCB(addr) {
    const op = this.fetch8();
    const r = op & 7;
    let v = this._getR(r, addr);
    const kind = op >> 6;
    const bit = (op >> 3) & 7;
    if (kind === 0) {
      let c = 0;
      if (bit === 0) { c = v >> 7; v = ((v << 1) | c) & 0xFF; }
      else if (bit === 1) { c = v & 1; v = ((v >> 1) | (c << 7)) & 0xFF; }
      else if (bit === 2) { c = v >> 7; v = ((v << 1) | (this.f & 1)) & 0xFF; }
      else if (bit === 3) { c = v & 1; v = ((v >> 1) | ((this.f & 1) << 7)) & 0xFF; }
      else if (bit === 4) { c = v >> 7; v = (v << 1) & 0xFF; }
      else if (bit === 5) { c = v & 1; v = ((v >> 1) | (v & 0x80)) & 0xFF; }
      else if (bit === 6) { c = v >> 7; v = ((v << 1) | 1) & 0xFF; }
      else { c = v & 1; v = (v >> 1) & 0xFF; }
      this.f = (v & 0x80) | (v === 0 ? 0x40 : 0) | PARITY[v] | c;
      this._setR(r, v, addr);
    } else if (kind === 1) {
      const z = (v & (1 << bit)) === 0 ? 0x44 : 0;
      this.f = (this.f & 1) | 0x10 | z;
    } else if (kind === 2) {
      this._setR(r, v & ~(1 << bit), addr);
    } else {
      this._setR(r, v | (1 << bit), addr);
    }
    return 8;
  }

  _execED() {
    const op = this.fetch8();
    if (op === 0x4D || op === 0x45) { this.iff1 = this.iff2; this.pc = this.pop16(); return 14; }
    if (op === 0x46) { this.im = 0; return 8; }
    if (op === 0x56) { this.im = 1; return 8; }
    if (op === 0x5E) { this.im = 2; return 8; }
    if (op === 0x47) { this.i = this.a; return 9; }
    if (op === 0x57) { this.a = this.i; return 9; }
    if (op === 0x44) { // NEG
      const v = this.a;
      this.a = 0;
      this._sub8(v, 0, true);
      return 8;
    }
    if ((op & 0xCF) === 0x42) { // SBC HL, rr
      const rp = (op >> 4) & 3;
      const val = rp === 0 ? this.bc : (rp === 1 ? this.de : (rp === 2 ? this.hl : this.sp));
      const c = this.f & 1;
      const res = this.hl - val - c;
      const hl16 = res & 0xFFFF;
      this.f = (hl16 & 0x8000 ? 0x80 : 0) | (hl16 === 0 ? 0x40 : 0) | 2 | (res < 0 ? 1 : 0);
      this.hl = hl16;
      return 15;
    }
    if ((op & 0xCF) === 0x4A) { // ADC HL, rr
      const rp = (op >> 4) & 3;
      const val = rp === 0 ? this.bc : (rp === 1 ? this.de : (rp === 2 ? this.hl : this.sp));
      const c = this.f & 1;
      const res = this.hl + val + c;
      const hl16 = res & 0xFFFF;
      this.f = (hl16 & 0x8000 ? 0x80 : 0) | (hl16 === 0 ? 0x40 : 0) | (res > 0xFFFF ? 1 : 0);
      this.hl = hl16;
      return 15;
    }
    if ((op & 0xCF) === 0x43) { // LD (nn), rr
      const a = this.fetch16();
      const rp = (op >> 4) & 3;
      const val = rp === 0 ? this.bc : (rp === 1 ? this.de : (rp === 2 ? this.hl : this.sp));
      this.write8(a, val & 0xFF);
      this.write8(a + 1, (val >> 8) & 0xFF);
      return 20;
    }
    if ((op & 0xCF) === 0x4B) { // LD rr, (nn)
      const a = this.fetch16();
      const val = this.read16(a);
      const rp = (op >> 4) & 3;
      if (rp === 0) this.bc = val;
      else if (rp === 1) this.de = val;
      else if (rp === 2) this.hl = val;
      else this.sp = val;
      return 20;
    }
    if (op === 0xA0) { // LDI
      this.write8(this.de, this.read8(this.hl));
      this.hl = (this.hl + 1) & 0xFFFF; this.de = (this.de + 1) & 0xFFFF; this.bc = (this.bc - 1) & 0xFFFF;
      this.f = (this.f & 0xC1) | (this.bc !== 0 ? 4 : 0);
      return 16;
    }
    if (op === 0xA8) { // LDD
      this.write8(this.de, this.read8(this.hl));
      this.hl = (this.hl - 1) & 0xFFFF; this.de = (this.de - 1) & 0xFFFF; this.bc = (this.bc - 1) & 0xFFFF;
      this.f = (this.f & 0xC1) | (this.bc !== 0 ? 4 : 0);
      return 16;
    }
    if (op === 0xA1 || op === 0xB1) { // CPI / CPIR
      do {
        const v = this.read8(this.hl);
        const r = (this.a - v) & 0xFF;
        this.hl = (this.hl + 1) & 0xFFFF;
        this.bc = (this.bc - 1) & 0xFFFF;
        this.f = (this.f & 1) | (r & 0x80) | (r === 0 ? 0x40 : 0) | (this.bc !== 0 ? 4 : 0) | 2;
        if (op === 0xA1 || r === 0) break;
      } while (this.bc !== 0);
      return 16;
    }
    if (op === 0xB0) { // LDIR
      while (this.bc !== 0) {
        this.write8(this.de, this.read8(this.hl));
        this.hl = (this.hl + 1) & 0xFFFF;
        this.de = (this.de + 1) & 0xFFFF;
        this.bc = (this.bc - 1) & 0xFFFF;
      }
      this.f &= 0xE9;
      return 21;
    }
    if (op === 0xB8) { // LDDR
      while (this.bc !== 0) {
        this.write8(this.de, this.read8(this.hl));
        this.hl = (this.hl - 1) & 0xFFFF;
        this.de = (this.de - 1) & 0xFFFF;
        this.bc = (this.bc - 1) & 0xFFFF;
      }
      this.f &= 0xE9;
      return 21;
    }
    if ((op & 0xC7) === 0x40) {
      const r = (op >> 3) & 7;
      const v = this.inPort(this.bc);
      this._setR(r, v, this.hl);
      this.f = (this.f & 1) | (v & 0x80) | (v === 0 ? 0x40 : 0) | PARITY[v];
      return 12;
    }
    if ((op & 0xC7) === 0x41) {
      this.outPort(this.bc, this._getR((op >> 3) & 7, this.hl));
      return 12;
    }
    return 8;
  }

  _execIdx(isIX) {
    const op = this.fetch8();
    const base = isIX ? this.ix : this.iy;
    const setBase = (v) => { if (isIX) this.ix = v & 0xFFFF; else this.iy = v & 0xFFFF; };

    if ((op & 0xCF) === 0x09) { // ADD IX/IY, rr
      const rp = (op >> 4) & 3;
      const val = rp === 0 ? this.bc : (rp === 1 ? this.de : (rp === 2 ? base : this.sp));
      const r = base + val;
      this.f = (this.f & 0xC4) | (r > 0xFFFF ? 1 : 0);
      setBase(r);
      return 15;
    }
    if (op === 0x21) { setBase(this.fetch16()); return 14; }
    if (op === 0x22) { const a = this.fetch16(); this.write8(a, base & 0xFF); this.write8(a + 1, base >> 8); return 20; }
    if (op === 0x2A) { setBase(this.read16(this.fetch16())); return 20; }
    if (op === 0x23) { setBase(base + 1); return 10; }
    if (op === 0x2B) { setBase(base - 1); return 10; }
    if (op === 0xE5) { this.push16(base); return 15; }
    if (op === 0xE1) { setBase(this.pop16()); return 14; }
    if (op === 0xE3) { const v = this.pop16(); this.push16(base); setBase(v); return 23; }
    if (op === 0xE9) { this.pc = base; return 8; }
    if (op === 0xF9) { this.sp = base; return 10; }
    if (op === 0xCB) {
      const d = this.fetchS8();
      return this._execCB((base + d) & 0xFFFF);
    }
    const d = this.fetchS8();
    return this._exec(op, (base + d) & 0xFFFF, true);
  }
}
