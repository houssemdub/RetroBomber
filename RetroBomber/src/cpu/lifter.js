// In-Browser Motorola 68000 Basic-Block Static Lifter
// Lifts M68k basic blocks (both neopen.sp1 BIOS and P-ROM) into flat JS functions keyed by 24-bit PC.

function m68kReadU16(cpu, addr) {
  addr &= 0xFFFFFF;
  if (addr >= 0xC00000 && addr < 0xC20000) {
    const a = addr & 0x1FFFF;
    return (cpu.bios[a] << 8) | cpu.bios[(a + 1) & 0x1FFFF];
  }
  if (addr + 1 < cpu.romP.length) {
    return (cpu.romP[addr] << 8) | cpu.romP[addr + 1];
  }
  return 0;
}

function m68kReadS16(cpu, addr) {
  const v = m68kReadU16(cpu, addr);
  return v >= 0x8000 ? v - 0x10000 : v;
}

function m68kReadU32(cpu, addr) {
  return ((m68kReadU16(cpu, addr) << 16) | m68kReadU16(cpu, addr + 2)) >>> 0;
}

function sizeInfo(sz) {
  if (sz === 0) return { bytes: 1, mask: 0xFF, sign: 0x80, shift: 24, rw: "8" };
  if (sz === 1) return { bytes: 2, mask: 0xFFFF, sign: 0x8000, shift: 16, rw: "16" };
  return { bytes: 4, mask: 0xFFFFFFFF, sign: 0x80000000, shift: 0, rw: "32" };
}

function condExpr(cc) {
  switch (cc) {
    case 0: return "true";                                         // T
    case 1: return "false";                                        // F
    case 2: return "((c.sr & 5) === 0)";                           // HI: !C && !Z
    case 3: return "((c.sr & 5) !== 0)";                           // LS: C || Z
    case 4: return "((c.sr & 1) === 0)";                           // CC: !C
    case 5: return "((c.sr & 1) !== 0)";                           // CS: C
    case 6: return "((c.sr & 4) === 0)";                           // NE: !Z
    case 7: return "((c.sr & 4) !== 0)";                           // EQ: Z
    case 8: return "((c.sr & 2) === 0)";                           // VC: !V
    case 9: return "((c.sr & 2) !== 0)";                           // VS: V
    case 10: return "((c.sr & 8) === 0)";                          // PL: !N
    case 11: return "((c.sr & 8) !== 0)";                          // MI: N
    case 12: return "((((c.sr >> 3) ^ (c.sr >> 1)) & 1) === 0)";   // GE: N == V
    case 13: return "((((c.sr >> 3) ^ (c.sr >> 1)) & 1) !== 0)";   // LT: N != V
    case 14: return "(((c.sr & 4) === 0) && ((((c.sr >> 3) ^ (c.sr >> 1)) & 1) === 0))"; // GT
    case 15: return "(((c.sr & 4) !== 0) || ((((c.sr >> 3) ^ (c.sr >> 1)) & 1) !== 0))"; // LE
  }
  return "false";
}

// Parse Effective Address, advancing `cur` via returned { nextPc, ... }
function parseEA(cpu, mode, reg, bytes, cur, eaVar = "_ea") {
  if (mode === 0) {
    return {
      nextPc: cur,
      kind: "D",
      reg,
      read: (mask) => `(c.d[${reg}] & ${mask}) >>> 0`,
      write: (valExpr, sz) => {
        if (sz === 0) return `c.d[${reg}] = (c.d[${reg}] & ~0xFF) | ((${valExpr}) & 0xFF);`;
        if (sz === 1) return `c.d[${reg}] = (c.d[${reg}] & ~0xFFFF) | ((${valExpr}) & 0xFFFF);`;
        return `c.d[${reg}] = (${valExpr}) | 0;`;
      },
    };
  }
  if (mode === 1) {
    return {
      nextPc: cur,
      kind: "A",
      reg,
      read: (mask) => `(c.a[${reg}] & ${mask}) >>> 0`,
      write: (valExpr, sz) => {
        if (sz === 1) return `c.a[${reg}] = ((${valExpr}) << 16) >> 16;`;
        return `c.a[${reg}] = (${valExpr}) | 0;`;
      },
    };
  }
  if (mode === 2) {
    return { nextPc: cur, kind: "MEM", addr: `c.a[${reg}]`, setup: "" };
  }
  if (mode === 3) {
    const step = reg === 7 && bytes === 1 ? 2 : bytes;
    return {
      nextPc: cur,
      kind: "MEM",
      addr: eaVar,
      setup: `let ${eaVar} = c.a[${reg}] & 0xFFFFFF; c.a[${reg}] = (c.a[${reg}] + ${step}) | 0;`,
      postInc: reg,
      step,
    };
  }
  if (mode === 4) {
    const step = reg === 7 && bytes === 1 ? 2 : bytes;
    return {
      nextPc: cur,
      kind: "MEM",
      addr: eaVar,
      setup: `c.a[${reg}] = (c.a[${reg}] - ${step}) | 0; let ${eaVar} = c.a[${reg}] & 0xFFFFFF;`,
      preDec: reg,
      step,
    };
  }
  if (mode === 5) {
    const d = m68kReadS16(cpu, cur);
    return { nextPc: cur + 2, kind: "MEM", addr: `((c.a[${reg}] + ${d}) & 0xFFFFFF)`, setup: "" };
  }
  if (mode === 6) {
    const ext = m68kReadU16(cpu, cur);
    const d = (ext & 0xFF) >= 0x80 ? (ext & 0xFF) - 0x100 : (ext & 0xFF);
    const xArr = (ext & 0x8000) ? "c.a" : "c.d";
    const xReg = (ext >> 12) & 7;
    const idxExpr = (ext & 0x0800) ? `${xArr}[${xReg}]` : `((${xArr}[${xReg}] << 16) >> 16)`;
    return { nextPc: cur + 2, kind: "MEM", addr: `((c.a[${reg}] + ${d} + ${idxExpr}) & 0xFFFFFF)`, setup: "" };
  }
  if (mode === 7) {
    if (reg === 0) {
      const addr = m68kReadS16(cpu, cur) & 0xFFFFFF;
      return { nextPc: cur + 2, kind: "MEM", addr: `${addr}`, setup: "" };
    }
    if (reg === 1) {
      const addr = m68kReadU32(cpu, cur) & 0xFFFFFF;
      return { nextPc: cur + 4, kind: "MEM", addr: `${addr}`, setup: "" };
    }
    if (reg === 2) {
      const d = m68kReadS16(cpu, cur);
      const addr = (cur + d) & 0xFFFFFF;
      return { nextPc: cur + 2, kind: "MEM", addr: `${addr}`, setup: "" };
    }
    if (reg === 3) {
      const ext = m68kReadU16(cpu, cur);
      const d = (ext & 0xFF) >= 0x80 ? (ext & 0xFF) - 0x100 : (ext & 0xFF);
      const xArr = (ext & 0x8000) ? "c.a" : "c.d";
      const xReg = (ext >> 12) & 7;
      const idxExpr = (ext & 0x0800) ? `${xArr}[${xReg}]` : `((${xArr}[${xReg}] << 16) >> 16)`;
      const base = (cur + d) & 0xFFFFFF;
      return { nextPc: cur + 2, kind: "MEM", addr: `((${base} + ${idxExpr}) & 0xFFFFFF)`, setup: "" };
    }
    if (reg === 4) {
      let imm;
      if (bytes === 1) { imm = m68kReadU16(cpu, cur) & 0xFF; cur += 2; }
      else if (bytes === 2) { imm = m68kReadU16(cpu, cur); cur += 2; }
      else { imm = m68kReadU32(cpu, cur); cur += 4; }
      return {
        nextPc: cur,
        kind: "IMM",
        imm,
        read: () => `${imm >>> 0}`,
      };
    }
  }
  return null;
}

function emitReadEA(ea, sz, varName = "_v") {
  const { mask, rw } = sizeInfo(sz);
  if (ea.kind === "D" || ea.kind === "A" || ea.kind === "IMM") {
    return `const ${varName} = ${ea.read(mask)};`;
  }
  return `${ea.setup} const ${varName} = c.read${rw}(${ea.addr});`;
}

function emitWriteEA(ea, sz, valExpr) {
  const { rw } = sizeInfo(sz);
  if (ea.kind === "D" || ea.kind === "A") {
    return ea.write(valExpr, sz);
  }
  return `${ea.setup} c.write${rw}(${ea.addr}, ${valExpr});`;
}

function emitRmwEA(ea, sz, opBodyFn) {
  // opBodyFn(valVar) -> { code, resExpr }
  const { rw } = sizeInfo(sz);
  if (ea.kind === "D" || ea.kind === "A") {
    const { mask } = sizeInfo(sz);
    const { code, resExpr } = opBodyFn("_v");
    return `const _v = ${ea.read(mask)}; ${code} ${ea.write(resExpr, sz)}`;
  }
  const { code, resExpr } = opBodyFn("_v");
  return `${ea.setup} const _a = ${ea.addr}; const _v = c.read${rw}(_a); ${code} c.write${rw}(_a, ${resExpr});`;
}

function emitFlagsNZ(resVar, sz, keepX = true) {
  const { sign, mask } = sizeInfo(sz);
  const xMask = keepX ? "0xFFE0 | (c.sr & 0x10)" : "0xFFE0";
  return `const _r = (${resVar}) & ${mask}; c.sr = (c.sr & (${xMask})) | ((_r === 0) ? 4 : 0) | ((_r & ${sign}) ? 8 : 0);`;
}

function emitAddFlags(dstVar, srcVar, resVar, sz, setX = true) {
  const { sign, mask } = sizeInfo(sz);
  const d = `(${dstVar}) & ${mask}`;
  const s = `(${srcVar}) & ${mask}`;
  const r = `(${resVar}) & ${mask}`;
  const cExpr = `((((${s}) & (${d})) | ((~${r}) & ((${s}) | (${d})))) & ${sign}) ? 1 : 0`;
  const vExpr = `((~((${d}) ^ (${s})) & ((${d}) ^ (${r}))) & ${sign}) ? 2 : 0`;
  const xExpr = setX ? " | (_c << 4)" : "";
  const srMask = setX ? "0xFFE0" : "0xFFF0";
  return `const _r = (${r}) >>> 0; const _c = ${cExpr}; c.sr = (c.sr & ${srMask}) | _c | (${vExpr}) | (_r === 0 ? 4 : 0) | ((_r & ${sign}) ? 8 : 0)${xExpr};`;
}

function emitSubFlags(dstVar, srcVar, resVar, sz, setX = true) {
  const { sign, mask } = sizeInfo(sz);
  const d = `(${dstVar}) & ${mask}`;
  const s = `(${srcVar}) & ${mask}`;
  const r = `(${resVar}) & ${mask}`;
  const cExpr = `((((${s}) & (~${d})) | ((${r}) & ((~${d}) | (${s})))) & ${sign}) ? 1 : 0`;
  const vExpr = `((((${d}) ^ (${s})) & ((${d}) ^ (${r}))) & ${sign}) ? 2 : 0`;
  const xExpr = setX ? " | (_c << 4)" : "";
  const srMask = setX ? "0xFFE0" : "0xFFF0";
  return `const _r = (${r}) >>> 0; const _c = ${cExpr}; c.sr = (c.sr & ${srMask}) | _c | (${vExpr}) | (_r === 0 ? 4 : 0) | ((_r & ${sign}) ? 8 : 0)${xExpr};`;
}

export function liftBlockAt(cpu, entryPc) {
  entryPc &= 0xFFFFFF;
  let pc = entryPc;
  const lines = [];
  let term = false;
  let count = 0;

  while (!term && count < 64) {
    count++;
    const op = m68kReadU16(cpu, pc);
    let cur = (pc + 2) & 0xFFFFFF;
    const hi = (op >> 12) & 0xF;
    let code = null;
    let cyc = 4;

    if (hi === 0) {
      if (op === 0x003C || op === 0x007C || op === 0x023C || op === 0x027C || op === 0x0A3C || op === 0x0A7C) {
        const imm = m68kReadU16(cpu, cur); cur += 2;
        const isSr = (op & 0x0040) !== 0;
        const kind = (op >> 8) & 0xF;
        const expr = kind === 0 ? `(c.sr | ${imm})` : (kind === 2 ? `(c.sr & ${imm})` : `(c.sr ^ ${imm})`);
        if (isSr) code = `c.setSR(${expr});`;
        else code = `c.sr = (c.sr & 0xFF00) | (${expr} & 0x1F);`;
        cyc = 20;
      } else if ((op & 0x0100) !== 0 && (op & 0x0038) === 0x0008) {
        // MOVEP
        const dreg = (op >> 9) & 7;
        const areg = op & 7;
        const disp = m68kReadS16(cpu, cur); cur += 2;
        const isLong = (op & 0x0040) !== 0;
        const toMem = (op & 0x0080) !== 0;
        if (toMem) {
          code = isLong
            ? `{ const _a = c.a[${areg}] + ${disp}; const _v = c.d[${dreg}]; c.write8(_a, _v >>> 24); c.write8(_a + 2, _v >>> 16); c.write8(_a + 4, _v >>> 8); c.write8(_a + 6, _v); }`
            : `{ const _a = c.a[${areg}] + ${disp}; const _v = c.d[${dreg}]; c.write8(_a, _v >>> 8); c.write8(_a + 2, _v); }`;
        } else {
          code = isLong
            ? `{ const _a = c.a[${areg}] + ${disp}; c.d[${dreg}] = ((c.read8(_a) << 24) | (c.read8(_a + 2) << 16) | (c.read8(_a + 4) << 8) | c.read8(_a + 6)) | 0; }`
            : `{ const _a = c.a[${areg}] + ${disp}; c.d[${dreg}] = (c.d[${dreg}] & ~0xFFFF) | (c.read8(_a) << 8) | c.read8(_a + 2); }`;
        }
        cyc = isLong ? 24 : 16;
      } else if ((op & 0x0100) !== 0 || (op & 0x0F00) === 0x0800) {
        // BTST / BCHG / BCLR / BSET
        const isDyn = (op & 0x0100) !== 0;
        const bitOp = (op >> 6) & 3;
        let bitExpr;
        if (isDyn) {
          bitExpr = `c.d[${(op >> 9) & 7}]`;
        } else {
          bitExpr = `${m68kReadU16(cpu, cur) & 0xFF}`;
          cur += 2;
        }
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, 1, cur);
        if (ea) {
          cur = ea.nextPc;
          if (ea.kind === "D") {
            const bitMask = `(1 << ((${bitExpr}) & 31))`;
            if (bitOp === 0) code = `c.sr = (c.sr & ~4) | (((c.d[${ea.reg}] & ${bitMask}) === 0) ? 4 : 0);`;
            else if (bitOp === 1) code = `{ const _m = ${bitMask}; c.sr = (c.sr & ~4) | (((c.d[${ea.reg}] & _m) === 0) ? 4 : 0); c.d[${ea.reg}] ^= _m; }`;
            else if (bitOp === 2) code = `{ const _m = ${bitMask}; c.sr = (c.sr & ~4) | (((c.d[${ea.reg}] & _m) === 0) ? 4 : 0); c.d[${ea.reg}] &= ~_m; }`;
            else code = `{ const _m = ${bitMask}; c.sr = (c.sr & ~4) | (((c.d[${ea.reg}] & _m) === 0) ? 4 : 0); c.d[${ea.reg}] |= _m; }`;
          } else {
            const bitMask = `(1 << ((${bitExpr}) & 7))`;
            if (bitOp === 0) {
              code = `{ ${emitReadEA(ea, 0, "_v")} c.sr = (c.sr & ~4) | (((_v & ${bitMask}) === 0) ? 4 : 0); }`;
            } else {
              const mut = bitOp === 1 ? "_v ^ _m" : (bitOp === 2 ? "_v & ~_m" : "_v | _m");
              code = `{ ${ea.setup} const _a = ${ea.addr}; const _v = c.read8(_a); const _m = ${bitMask}; c.sr = (c.sr & ~4) | (((_v & _m) === 0) ? 4 : 0); c.write8(_a, ${mut}); }`;
            }
          }
          cyc = 8;
        }
      } else {
        // Immediate: ORI(0), ANDI(2), SUBI(4), ADDI(6), EORI(A), CMPI(C)
        const sub = op & 0x0E00;
        const sz = (op >> 6) & 3;
        if (sz < 3 && (sub === 0x0000 || sub === 0x0200 || sub === 0x0400 || sub === 0x0600 || sub === 0x0A00 || sub === 0x0C00)) {
          const { bytes } = sizeInfo(sz);
          let imm;
          if (bytes <= 2) { imm = m68kReadU16(cpu, cur) & (bytes === 1 ? 0xFF : 0xFFFF); cur += 2; }
          else { imm = m68kReadU32(cpu, cur); cur += 4; }
          const ea = parseEA(cpu, (op >> 3) & 7, op & 7, bytes, cur);
          if (ea) {
            cur = ea.nextPc;
            if (sub === 0x0C00) {
              code = `{ ${emitReadEA(ea, sz, "_v")} const _res = _v - ${imm >>> 0}; ${emitSubFlags("_v", `${imm >>> 0}`, "_res", sz, false)} }`;
            } else if (sub === 0x0400) {
              code = `{ ${emitRmwEA(ea, sz, (v) => ({ code: `const _res = ${v} - ${imm >>> 0}; ${emitSubFlags(v, `${imm >>> 0}`, "_res", sz, true)}`, resExpr: "_res" }))} }`;
            } else if (sub === 0x0600) {
              code = `{ ${emitRmwEA(ea, sz, (v) => ({ code: `const _res = ${v} + ${imm >>> 0}; ${emitAddFlags(v, `${imm >>> 0}`, "_res", sz, true)}`, resExpr: "_res" }))} }`;
            } else {
              const lop = sub === 0x0000 ? "|" : (sub === 0x0200 ? "&" : "^");
              code = `{ ${emitRmwEA(ea, sz, (v) => ({ code: `const _res = ${v} ${lop} ${imm >>> 0}; ${emitFlagsNZ("_res", sz)}`, resExpr: "_res" }))} }`;
            }
            cyc = bytes === 4 ? 16 : 8;
          }
        }
      }
    } else if (hi === 1 || hi === 2 || hi === 3) {
      // MOVE / MOVEA
      const sz = hi === 1 ? 0 : (hi === 3 ? 1 : 2);
      const { bytes } = sizeInfo(sz);
      const dstReg = (op >> 9) & 7;
      const dstMode = (op >> 6) & 7;
      const srcEa = parseEA(cpu, (op >> 3) & 7, op & 7, bytes, cur);
      if (srcEa) {
        cur = srcEa.nextPc;
        const dstEa = parseEA(cpu, dstMode, dstReg, bytes, cur, "_eaDst");
        if (dstEa) {
          cur = dstEa.nextPc;
          if (dstMode === 1) {
            code = `{ ${emitReadEA(srcEa, sz, "_v")} ${dstEa.write("_v", sz)} }`;
          } else {
            code = `{ ${emitReadEA(srcEa, sz, "_v")} ${emitWriteEA(dstEa, sz, "_v")} ${emitFlagsNZ("_v", sz)} }`;
          }
          cyc = bytes === 4 ? 12 : 8;
        }
      }
    } else if (hi === 4) {
      if (op === 0x4E70) { code = ""; cyc = 132; } // RESET
      else if (op === 0x4E71) { code = ""; cyc = 4; } // NOP
      else if (op === 0x4E72) { // STOP
        const imm = m68kReadU16(cpu, cur); cur += 2;
        code = `c.setSR(${imm}); c.stopped = true; c.pc = ${cur}; c.cycles += 4; return;`;
        term = true;
      } else if (op === 0x4E73) { // RTE
        code = `const _nsr = c.pop16(); c.pc = c.pop32() & 0xFFFFFF; c.setSR(_nsr); c.cycles += 20; return;`;
        term = true;
      } else if (op === 0x4E75) { // RTS
        code = `c.pc = c.pop32() & 0xFFFFFF; c.cycles += 16; return;`;
        term = true;
      } else if (op === 0x4E76) { // TRAPV
        code = `if (c.sr & 2) { c.pc = ${cur}; c.trap(7); return; }`;
        cyc = 4;
      } else if (op === 0x4E77) { // RTR
        code = `const _ccr = c.pop16() & 0x1F; c.sr = (c.sr & 0xFFE0) | _ccr; c.pc = c.pop32() & 0xFFFFFF; c.cycles += 20; return;`;
        term = true;
      } else if (op === 0x4AFC) { // ILLEGAL
        code = `c.pc = ${pc}; c.trap(4); return;`;
        term = true;
      } else if ((op & 0xFFF0) === 0x4E40) { // TRAP #n
        code = `c.pc = ${cur}; c.trap(${32 + (op & 0xF)}); return;`;
        term = true;
      } else if ((op & 0xFFF8) === 0x4E50) { // LINK
        const r = op & 7;
        const d = m68kReadS16(cpu, cur); cur += 2;
        code = `c.push32(c.a[${r}]); c.a[${r}] = c.a[7]; c.a[7] = (c.a[7] + ${d}) | 0;`;
        cyc = 16;
      } else if ((op & 0xFFF8) === 0x4E58) { // UNLK
        const r = op & 7;
        code = `c.a[7] = c.a[${r}]; c.a[${r}] = c.pop32() | 0;`;
        cyc = 12;
      } else if ((op & 0xFFF0) === 0x4E60) { // MOVE USP
        const r = op & 7;
        code = (op & 8) ? `c.a[${r}] = c.usp;` : `c.usp = c.a[${r}];`;
        cyc = 4;
      } else if ((op & 0xFFF8) === 0x4840) { // SWAP
        const r = op & 7;
        code = `{ const _v = ((c.d[${r}] & 0xFFFF) << 16) | ((c.d[${r}] >>> 16) & 0xFFFF); c.d[${r}] = _v | 0; ${emitFlagsNZ("_v", 2)} }`;
        cyc = 4;
      } else if ((op & 0xFFB8) === 0x4880 && ((op >> 3) & 7) === 0) { // EXT
        const r = op & 7;
        if (op & 0x0040) {
          code = `{ const _v = (c.d[${r}] << 16) >> 16; c.d[${r}] = _v; ${emitFlagsNZ("_v", 2)} }`;
        } else {
          code = `{ const _v = (c.d[${r}] << 24) >> 24; c.d[${r}] = (c.d[${r}] & ~0xFFFF) | (_v & 0xFFFF); ${emitFlagsNZ("_v", 1)} }`;
        }
        cyc = 4;
      } else if ((op & 0xFFC0) === 0x4EC0) { // JMP
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, 4, cur);
        if (ea && ea.kind === "MEM") {
          cur = ea.nextPc;
          code = `${ea.setup} c.pc = ${ea.addr}; c.cycles += 8; return;`;
          term = true;
        }
      } else if ((op & 0xFFC0) === 0x4E80) { // JSR
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, 4, cur);
        if (ea && ea.kind === "MEM") {
          cur = ea.nextPc;
          code = `${ea.setup} const _t = ${ea.addr}; c.push32(${cur}); c.pc = _t; c.cycles += 16; return;`;
          term = true;
        }
      } else if ((op & 0xF1C0) === 0x41C0) { // LEA
        const areg = (op >> 9) & 7;
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, 4, cur);
        if (ea && ea.kind === "MEM") {
          cur = ea.nextPc;
          code = `{ ${ea.setup} c.a[${areg}] = (${ea.addr}) | 0; }`;
          cyc = 8;
        }
      } else if ((op & 0xF1C0) === 0x4180) { // CHK
        const dreg = (op >> 9) & 7;
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, 2, cur);
        if (ea) {
          cur = ea.nextPc;
          code = `{ ${emitReadEA(ea, 1, "_v")} const _d = (c.d[${dreg}] << 16) >> 16; const _s = (_v << 16) >> 16; if (_d < 0) { c.sr |= 8; c.pc = ${cur}; c.trap(6); return; } if (_d > _s) { c.sr &= ~8; c.pc = ${cur}; c.trap(6); return; } }`;
          cyc = 10;
        }
      } else if ((op & 0xFB80) === 0x4880 && ((op >> 3) & 7) >= 2) { // MOVEM
        const mask = m68kReadU16(cpu, cur); cur += 2;
        const isLong = (op & 0x0040) !== 0;
        const toReg = (op & 0x0400) !== 0;
        const mode = (op >> 3) & 7;
        const reg = op & 7;
        const step = isLong ? 4 : 2;
        const rw = isLong ? "32" : "16";
        if (!toReg && mode === 4) {
          // MOVEM <list>,-(An)
          const stmts = [`let _a = c.a[${reg}];`];
          for (let i = 0; i < 16; i++) {
            if (mask & (1 << i)) {
              const rIdx = 15 - i;
              const src = rIdx >= 8 ? `c.a[${rIdx - 8}]` : `c.d[${rIdx}]`;
              stmts.push(`_a = (_a - ${step}) | 0; c.write${rw}(_a & 0xFFFFFF, ${src});`);
            }
          }
          stmts.push(`c.a[${reg}] = _a;`);
          code = `{ ${stmts.join(" ")} }`;
          cyc = 16;
        } else if (toReg && mode === 3) {
          // MOVEM (An)+,<list>
          const stmts = [`let _a = c.a[${reg}];`];
          let writeAn = false;
          for (let i = 0; i < 16; i++) {
            if (mask & (1 << i)) {
              const dst = i >= 8 ? `c.a[${i - 8}]` : `c.d[${i}]`;
              if (i - 8 === reg) writeAn = true;
              const val = isLong ? `c.read32(_a & 0xFFFFFF) | 0` : `((c.read16(_a & 0xFFFFFF) << 16) >> 16)`;
              stmts.push(`${dst} = ${val}; _a = (_a + ${step}) | 0;`);
            }
          }
          if (!writeAn) stmts.push(`c.a[${reg}] = _a;`);
          code = `{ ${stmts.join(" ")} }`;
          cyc = 16;
        } else {
          const ea = parseEA(cpu, mode, reg, step, cur);
          if (ea && ea.kind === "MEM") {
            cur = ea.nextPc;
            const stmts = [`${ea.setup} let _a = ${ea.addr};`];
            for (let i = 0; i < 16; i++) {
              if (mask & (1 << i)) {
                const target = i >= 8 ? `c.a[${i - 8}]` : `c.d[${i}]`;
                if (toReg) {
                  const val = isLong ? `c.read32(_a & 0xFFFFFF) | 0` : `((c.read16(_a & 0xFFFFFF) << 16) >> 16)`;
                  stmts.push(`${target} = ${val}; _a = (_a + ${step}) | 0;`);
                } else {
                  stmts.push(`c.write${rw}(_a & 0xFFFFFF, ${target}); _a = (_a + ${step}) | 0;`);
                }
              }
            }
            code = `{ ${stmts.join(" ")} }`;
            cyc = 16;
          }
        }
      } else if ((op & 0xFFC0) === 0x40C0) { // MOVE SR,<ea>
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, 2, cur);
        if (ea) { cur = ea.nextPc; code = `{ ${emitWriteEA(ea, 1, "c.sr")} }`; cyc = 8; }
      } else if ((op & 0xFFC0) === 0x44C0) { // MOVE <ea>,CCR
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, 2, cur);
        if (ea) { cur = ea.nextPc; code = `{ ${emitReadEA(ea, 1, "_v")} c.sr = (c.sr & 0xFF00) | (_v & 0x1F); }`; cyc = 12; }
      } else if ((op & 0xFFC0) === 0x46C0) { // MOVE <ea>,SR
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, 2, cur);
        if (ea) { cur = ea.nextPc; code = `{ ${emitReadEA(ea, 1, "_v")} c.setSR(_v); }`; cyc = 12; }
      } else if ((op & 0xFFC0) === 0x4840) { // PEA
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, 4, cur);
        if (ea && ea.kind === "MEM") { cur = ea.nextPc; code = `{ ${ea.setup} c.push32(${ea.addr}); }`; cyc = 12; }
      } else if ((op & 0xFFC0) === 0x4AC0) { // TAS
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, 1, cur);
        if (ea) {
          cur = ea.nextPc;
          code = `{ ${emitRmwEA(ea, 0, (v) => ({ code: `${emitFlagsNZ(v, 0)}`, resExpr: `${v} | 0x80` }))} }`;
          cyc = 14;
        }
      } else {
        // NEGX(0), CLR(2), NEG(4), NOT(6), TST(A)
        const sub = op & 0xFF00;
        const sz = (op >> 6) & 3;
        if (sz < 3 && (sub === 0x4000 || sub === 0x4200 || sub === 0x4400 || sub === 0x4600 || sub === 0x4A00)) {
          const { bytes } = sizeInfo(sz);
          const ea = parseEA(cpu, (op >> 3) & 7, op & 7, bytes, cur);
          if (ea) {
            cur = ea.nextPc;
            if (sub === 0x4200) { // CLR
              code = `{ ${emitWriteEA(ea, sz, "0")} c.sr = (c.sr & 0xFFF0) | 4; }`;
            } else if (sub === 0x4A00) { // TST
              code = `{ ${emitReadEA(ea, sz, "_v")} ${emitFlagsNZ("_v", sz)} }`;
            } else if (sub === 0x4600) { // NOT
              code = `{ ${emitRmwEA(ea, sz, (v) => ({ code: `const _res = ~(${v}); ${emitFlagsNZ("_res", sz)}`, resExpr: "_res" }))} }`;
            } else if (sub === 0x4400) { // NEG
              code = `{ ${emitRmwEA(ea, sz, (v) => ({ code: `const _res = 0 - (${v}); ${emitSubFlags("0", v, "_res", sz, true)}`, resExpr: "_res" }))} }`;
            } else { // NEGX
              code = `{ ${emitRmwEA(ea, sz, (v) => ({ code: `const _x = (c.sr >> 4) & 1; const _res = 0 - (${v}) - _x; ${emitSubFlags("0", `(${v}) + _x`, "_res", sz, true)}`, resExpr: "_res" }))} }`;
            }
            cyc = 6;
          }
        }
      }
    } else if (hi === 5) {
      const sz = (op >> 6) & 3;
      if (sz === 3) {
        const cc = (op >> 8) & 0xF;
        if ((op & 0x0038) === 0x0008) {
          // DBcc
          const r = op & 7;
          const d = m68kReadS16(cpu, cur);
          const tgt = (cur + d) & 0xFFFFFF;
          cur += 2;
          code = `if (!(${condExpr(cc)})) { const _cnt = ((c.d[${r}] & 0xFFFF) - 1); c.d[${r}] = (c.d[${r}] & ~0xFFFF) | (_cnt & 0xFFFF); if (_cnt >= 0) { c.pc = ${tgt}; c.cycles += 10; return; } } c.pc = ${cur}; c.cycles += 12; return;`;
          term = true;
        } else {
          // Scc
          const ea = parseEA(cpu, (op >> 3) & 7, op & 7, 1, cur);
          if (ea) {
            cur = ea.nextPc;
            code = `{ const _sv = (${condExpr(cc)}) ? 0xFF : 0; ${emitWriteEA(ea, 0, "_sv")} }`;
            cyc = 6;
          }
        }
      } else {
        // ADDQ / SUBQ
        let q = (op >> 9) & 7;
        if (q === 0) q = 8;
        const isSub = (op & 0x0100) !== 0;
        const { bytes } = sizeInfo(sz);
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, bytes, cur);
        if (ea) {
          cur = ea.nextPc;
          if (ea.kind === "A") {
            code = isSub ? `c.a[${ea.reg}] = (c.a[${ea.reg}] - ${q}) | 0;` : `c.a[${ea.reg}] = (c.a[${ea.reg}] + ${q}) | 0;`;
          } else if (isSub) {
            code = `{ ${emitRmwEA(ea, sz, (v) => ({ code: `const _res = ${v} - ${q}; ${emitSubFlags(v, `${q}`, "_res", sz, true)}`, resExpr: "_res" }))} }`;
          } else {
            code = `{ ${emitRmwEA(ea, sz, (v) => ({ code: `const _res = ${v} + ${q}; ${emitAddFlags(v, `${q}`, "_res", sz, true)}`, resExpr: "_res" }))} }`;
          }
          cyc = 6;
        }
      }
    } else if (hi === 6) {
      // BRA / BSR / Bcc
      const cc = (op >> 8) & 0xF;
      const d8 = op & 0xFF;
      let tgt;
      if (d8 === 0) {
        const d = m68kReadS16(cpu, cur);
        tgt = (cur + d) & 0xFFFFFF;
        cur += 2;
      } else {
        const d = d8 >= 0x80 ? d8 - 0x100 : d8;
        tgt = (cur + d) & 0xFFFFFF;
      }
      if (cc === 0) {
        code = `c.pc = ${tgt}; c.cycles += 10; return;`;
      } else if (cc === 1) {
        code = `c.push32(${cur}); c.pc = ${tgt}; c.cycles += 18; return;`;
      } else {
        code = `if (${condExpr(cc)}) { c.pc = ${tgt}; c.cycles += 10; return; } c.pc = ${cur}; c.cycles += 8; return;`;
      }
      term = true;
    } else if (hi === 7 && (op & 0x0100) === 0) {
      // MOVEQ
      const dreg = (op >> 9) & 7;
      const imm = (op & 0xFF) >= 0x80 ? (op & 0xFF) - 0x100 : (op & 0xFF);
      code = `c.d[${dreg}] = ${imm}; c.sr = (c.sr & 0xFFF0) | (${imm === 0 ? 4 : (imm < 0 ? 8 : 0)});`;
      cyc = 4;
    } else if (hi === 8) {
      // OR / DIVU / DIVS / SBCD
      const opm = (op >> 6) & 7;
      const dreg = (op >> 9) & 7;
      if (opm === 3 || opm === 7) {
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, 2, cur);
        if (ea) {
          cur = ea.nextPc;
          if (opm === 3) { // DIVU
            code = `{ ${emitReadEA(ea, 1, "_s")} if (_s === 0) { c.pc = ${cur}; c.trap(5); return; } const _d = c.d[${dreg}] >>> 0; const _q = (_d / _s) >>> 0; if (_q > 0xFFFF) { c.sr |= 2; } else { const _rem = (_d % _s) & 0xFFFF; c.d[${dreg}] = ((_rem << 16) | (_q & 0xFFFF)) | 0; c.sr = (c.sr & 0xFFF0) | (_q === 0 ? 4 : ((_q & 0x8000) ? 8 : 0)); } }`;
          } else { // DIVS
            code = `{ ${emitReadEA(ea, 1, "_s")} const _ss = (_s << 16) >> 16; if (_ss === 0) { c.pc = ${cur}; c.trap(5); return; } const _d = c.d[${dreg}] | 0; const _q = (_d / _ss) | 0; if (_q < -32768 || _q > 32767) { c.sr |= 2; } else { const _rem = (_d % _ss) & 0xFFFF; c.d[${dreg}] = ((_rem << 16) | (_q & 0xFFFF)) | 0; c.sr = (c.sr & 0xFFF0) | ((_q & 0xFFFF) === 0 ? 4 : ((_q & 0x8000) ? 8 : 0)); } }`;
          }
          cyc = 140;
        }
      } else if ((op & 0x01F0) === 0x0100) {
        const rx = dreg, ry = op & 7;
        const bcdHelper = `const _x = (c.sr >> 4) & 1; let _lo = (_dst & 0xF) - (_src & 0xF) - _x; let _borrow = 0; if (_lo < 0) { _lo += 10; _borrow = 1; } let _hi = ((_dst >> 4) & 0xF) - ((_src >> 4) & 0xF) - _borrow; let _cf = 0; if (_hi < 0) { _hi += 10; _cf = 1; } const _res = ((_hi << 4) | (_lo & 0xF)) & 0xFF; c.sr = (c.sr & ~0x15) | (_cf ? 0x11 : 0) | (_res !== 0 ? 0 : (c.sr & 4));`;
        if (op & 8) {
          code = `{ c.a[${ry}] = (c.a[${ry}] - 1) | 0; c.a[${rx}] = (c.a[${rx}] - 1) | 0; const _src = c.read8(c.a[${ry}] & 0xFFFFFF); const _dst = c.read8(c.a[${rx}] & 0xFFFFFF); ${bcdHelper} c.write8(c.a[${rx}] & 0xFFFFFF, _res); }`;
        } else {
          code = `{ const _src = c.d[${ry}] & 0xFF; const _dst = c.d[${rx}] & 0xFF; ${bcdHelper} c.d[${rx}] = (c.d[${rx}] & ~0xFF) | _res; }`;
        }
        cyc = 10;
      } else {
        const sz = opm & 3;
        const { bytes, mask } = sizeInfo(sz);
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, bytes, cur);
        if (ea) {
          cur = ea.nextPc;
          if (opm >= 4) {
            code = `{ ${emitRmwEA(ea, sz, (v) => ({ code: `const _res = ${v} | (c.d[${dreg}] & ${mask}); ${emitFlagsNZ("_res", sz)}`, resExpr: "_res" }))} }`;
          } else {
            code = `{ ${emitReadEA(ea, sz, "_v")} const _res = (c.d[${dreg}] & ${mask}) | _v; ${sizeInfo(sz).bytes === 4 ? `c.d[${dreg}] = _res | 0;` : `c.d[${dreg}] = (c.d[${dreg}] & ~${mask}) | (_res & ${mask});`} ${emitFlagsNZ("_res", sz)} }`;
          }
          cyc = bytes === 4 ? 8 : 6;
        }
      }
    } else if (hi === 9 || hi === 13) {
      // SUB / SUBA / SUBX / ADD / ADDA / ADDX
      const isAdd = hi === 13;
      const opm = (op >> 6) & 7;
      const reg = (op >> 9) & 7;
      if (opm === 3 || opm === 7) {
        const sz = opm === 7 ? 2 : 1;
        const { bytes } = sizeInfo(sz);
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, bytes, cur);
        if (ea) {
          cur = ea.nextPc;
          const sExpr = sz === 1 ? "((_v << 16) >> 16)" : "(_v | 0)";
          code = `{ ${emitReadEA(ea, sz, "_v")} c.a[${reg}] = (c.a[${reg}] ${isAdd ? "+" : "-"} ${sExpr}) | 0; }`;
          cyc = 8;
        }
      } else if ((op & 0x0130) === 0x0100 && ((op >> 3) & 7) <= 1) {
        const sz = (op >> 6) & 3;
        if (sz < 3) {
          const ry = op & 7;
          const { bytes, mask, rw } = sizeInfo(sz);
          const flagFn = isAdd ? emitAddFlags : emitSubFlags;
          const opStr = isAdd ? "c.d[" + reg + "] + c.d[" + ry + "] + _x" : "c.d[" + reg + "] - c.d[" + ry + "] - _x";
          if (op & 8) {
            const step = bytes;
            code = `{ c.a[${ry}] = (c.a[${ry}] - ${step}) | 0; c.a[${reg}] = (c.a[${reg}] - ${step}) | 0; const _s = c.read${rw}(c.a[${ry}] & 0xFFFFFF); const _d = c.read${rw}(c.a[${reg}] & 0xFFFFFF); const _x = (c.sr >> 4) & 1; const _res = _d ${isAdd ? "+" : "-"} _s ${isAdd ? "+" : "-"} _x; ${flagFn("_d", "_s", "_res", sz, true)} c.write${rw}(c.a[${reg}] & 0xFFFFFF, _res); }`;
          } else {
            code = `{ const _s = c.d[${ry}] & ${mask}; const _d = c.d[${reg}] & ${mask}; const _x = (c.sr >> 4) & 1; const _res = _d ${isAdd ? "+" : "-"} _s ${isAdd ? "+" : "-"} _x; ${flagFn("_d", "_s", "_res", sz, true)} c.d[${reg}] = (c.d[${reg}] & ~${mask}) | (_res & ${mask}); }`;
          }
          cyc = 8;
        }
      } else {
        const sz = opm & 3;
        const { bytes, mask } = sizeInfo(sz);
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, bytes, cur);
        if (ea) {
          cur = ea.nextPc;
          const flagFn = isAdd ? emitAddFlags : emitSubFlags;
          const opSym = isAdd ? "+" : "-";
          if (opm >= 4) {
            code = `{ ${emitRmwEA(ea, sz, (v) => ({ code: `const _s = c.d[${reg}] & ${mask}; const _res = ${v} ${opSym} _s; ${flagFn(v, "_s", "_res", sz, true)}`, resExpr: "_res" }))} }`;
          } else {
            code = `{ ${emitReadEA(ea, sz, "_s")} const _d = c.d[${reg}] & ${mask}; const _res = _d ${opSym} _s; ${flagFn("_d", "_s", "_res", sz, true)} ${bytes === 4 ? `c.d[${reg}] = _res | 0;` : `c.d[${reg}] = (c.d[${reg}] & ~${mask}) | (_res & ${mask});`} }`;
          }
          cyc = bytes === 4 ? 8 : 6;
        }
      }
    } else if (hi === 11) {
      // CMP / CMPA / CMPM / EOR
      const opm = (op >> 6) & 7;
      const reg = (op >> 9) & 7;
      if (opm === 3 || opm === 7) {
        const sz = opm === 7 ? 2 : 1;
        const { bytes } = sizeInfo(sz);
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, bytes, cur);
        if (ea) {
          cur = ea.nextPc;
          const sExpr = sz === 1 ? "(((_v << 16) >> 16) >>> 0)" : "(_v >>> 0)";
          code = `{ ${emitReadEA(ea, sz, "_v")} const _s = ${sExpr}; const _d = c.a[${reg}] >>> 0; const _res = _d - _s; ${emitSubFlags("_d", "_s", "_res", 2, false)} }`;
          cyc = 6;
        }
      } else if (opm >= 4 && (op & 0x0038) === 0x0008) {
        const sz = opm & 3;
        const { bytes, rw } = sizeInfo(sz);
        const ry = op & 7;
        code = `{ const _s = c.read${rw}(c.a[${ry}] & 0xFFFFFF); c.a[${ry}] = (c.a[${ry}] + ${bytes}) | 0; const _d = c.read${rw}(c.a[${reg}] & 0xFFFFFF); c.a[${reg}] = (c.a[${reg}] + ${bytes}) | 0; const _res = _d - _s; ${emitSubFlags("_d", "_s", "_res", sz, false)} }`;
        cyc = 12;
      } else {
        const sz = opm & 3;
        const { bytes, mask } = sizeInfo(sz);
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, bytes, cur);
        if (ea) {
          cur = ea.nextPc;
          if (opm >= 4) {
            code = `{ ${emitRmwEA(ea, sz, (v) => ({ code: `const _res = ${v} ^ (c.d[${reg}] & ${mask}); ${emitFlagsNZ("_res", sz)}`, resExpr: "_res" }))} }`;
          } else {
            code = `{ ${emitReadEA(ea, sz, "_s")} const _d = c.d[${reg}] & ${mask}; const _res = _d - _s; ${emitSubFlags("_d", "_s", "_res", sz, false)} }`;
          }
          cyc = bytes === 4 ? 8 : 6;
        }
      }
    } else if (hi === 12) {
      // AND / MULU / MULS / ABCD / EXG
      const opm = (op >> 6) & 7;
      const reg = (op >> 9) & 7;
      if (opm === 3 || opm === 7) {
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, 2, cur);
        if (ea) {
          cur = ea.nextPc;
          if (opm === 3) {
            code = `{ ${emitReadEA(ea, 1, "_s")} const _res = ((c.d[${reg}] & 0xFFFF) * (_s & 0xFFFF)) >>> 0; c.d[${reg}] = _res | 0; ${emitFlagsNZ("_res", 2)} }`;
          } else {
            code = `{ ${emitReadEA(ea, 1, "_s")} const _res = (((c.d[${reg}] << 16) >> 16) * ((_s << 16) >> 16)) | 0; c.d[${reg}] = _res; ${emitFlagsNZ("_res", 2)} }`;
          }
          cyc = 70;
        }
      } else if ((op & 0x01F0) === 0x0100) {
        const ry = op & 7;
        const bcdAdd = `const _x = (c.sr >> 4) & 1; let _lo = (_dst & 0xF) + (_src & 0xF) + _x; let _carry = 0; if (_lo > 9) { _lo -= 10; _carry = 1; } let _hi = ((_dst >> 4) & 0xF) + ((_src >> 4) & 0xF) + _carry; let _cf = 0; if (_hi > 9) { _hi -= 10; _cf = 1; } const _res = ((_hi << 4) | (_lo & 0xF)) & 0xFF; c.sr = (c.sr & ~0x15) | (_cf ? 0x11 : 0) | (_res !== 0 ? 0 : (c.sr & 4));`;
        if (op & 8) {
          code = `{ c.a[${ry}] = (c.a[${ry}] - 1) | 0; c.a[${reg}] = (c.a[${reg}] - 1) | 0; const _src = c.read8(c.a[${ry}] & 0xFFFFFF); const _dst = c.read8(c.a[${reg}] & 0xFFFFFF); ${bcdAdd} c.write8(c.a[${reg}] & 0xFFFFFF, _res); }`;
        } else {
          code = `{ const _src = c.d[${ry}] & 0xFF; const _dst = c.d[${reg}] & 0xFF; ${bcdAdd} c.d[${reg}] = (c.d[${reg}] & ~0xFF) | _res; }`;
        }
        cyc = 10;
      } else if ((op & 0x0130) === 0x0100 && (opm === 5 || opm === 6)) {
        const ry = op & 7;
        const mode = (op >> 3) & 0x1F;
        if (mode === 8) code = `{ const _t = c.d[${reg}]; c.d[${reg}] = c.d[${ry}]; c.d[${ry}] = _t; }`;
        else if (mode === 9) code = `{ const _t = c.a[${reg}]; c.a[${reg}] = c.a[${ry}]; c.a[${ry}] = _t; }`;
        else if (mode === 17) code = `{ const _t = c.d[${reg}]; c.d[${reg}] = c.a[${ry}]; c.a[${ry}] = _t; }`;
        cyc = 6;
      } else {
        const sz = opm & 3;
        const { bytes, mask } = sizeInfo(sz);
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, bytes, cur);
        if (ea) {
          cur = ea.nextPc;
          if (opm >= 4) {
            code = `{ ${emitRmwEA(ea, sz, (v) => ({ code: `const _res = ${v} & (c.d[${reg}] & ${mask}); ${emitFlagsNZ("_res", sz)}`, resExpr: "_res" }))} }`;
          } else {
            code = `{ ${emitReadEA(ea, sz, "_v")} const _res = (c.d[${reg}] & ${mask}) & _v; ${bytes === 4 ? `c.d[${reg}] = _res | 0;` : `c.d[${reg}] = (c.d[${reg}] & ~${mask}) | (_res & ${mask});`} ${emitFlagsNZ("_res", sz)} }`;
          }
          cyc = bytes === 4 ? 8 : 6;
        }
      }
    } else if (hi === 14) {
      // Shifts & Rotates
      const sz = (op >> 6) & 3;
      const isLeft = (op & 0x0100) !== 0;
      if (sz === 3) {
        const type = (op >> 9) & 3; // 0:AS, 1:LS, 2:ROX, 3:RO
        const ea = parseEA(cpu, (op >> 3) & 7, op & 7, 2, cur);
        if (ea) {
          cur = ea.nextPc;
          let fn;
          if (type === 0 && isLeft) fn = `const _c = (_v >> 15) & 1; const _r = (_v << 1) & 0xFFFF; const _ov = ((_v ^ _r) & 0x8000) ? 2 : 0; c.sr = (c.sr & ~0x1F) | _c | (_c << 4) | _ov | (_r === 0 ? 4 : 0) | ((_r & 0x8000) ? 8 : 0);`;
          else if (type === 0) fn = `const _c = _v & 1; const _r = (((_v << 16) >> 17)) & 0xFFFF; c.sr = (c.sr & ~0x1F) | _c | (_c << 4) | (_r === 0 ? 4 : 0) | ((_r & 0x8000) ? 8 : 0);`;
          else if (type === 1 && isLeft) fn = `const _c = (_v >> 15) & 1; const _r = (_v << 1) & 0xFFFF; c.sr = (c.sr & ~0x1F) | _c | (_c << 4) | (_r === 0 ? 4 : 0) | ((_r & 0x8000) ? 8 : 0);`;
          else if (type === 1) fn = `const _c = _v & 1; const _r = (_v >>> 1) & 0xFFFF; c.sr = (c.sr & ~0x1F) | _c | (_c << 4) | (_r === 0 ? 4 : 0) | ((_r & 0x8000) ? 8 : 0);`;
          else if (type === 2 && isLeft) fn = `const _x = (c.sr >> 4) & 1; const _c = (_v >> 15) & 1; const _r = ((_v << 1) | _x) & 0xFFFF; c.sr = (c.sr & ~0x1F) | _c | (_c << 4) | (_r === 0 ? 4 : 0) | ((_r & 0x8000) ? 8 : 0);`;
          else if (type === 2) fn = `const _x = (c.sr >> 4) & 1; const _c = _v & 1; const _r = ((_v >>> 1) | (_x << 15)) & 0xFFFF; c.sr = (c.sr & ~0x1F) | _c | (_c << 4) | (_r === 0 ? 4 : 0) | ((_r & 0x8000) ? 8 : 0);`;
          else if (isLeft) fn = `const _c = (_v >> 15) & 1; const _r = ((_v << 1) | _c) & 0xFFFF; c.sr = (c.sr & ~0x0F) | _c | (_r === 0 ? 4 : 0) | ((_r & 0x8000) ? 8 : 0);`;
          else fn = `const _c = _v & 1; const _r = ((_v >>> 1) | (_c << 15)) & 0xFFFF; c.sr = (c.sr & ~0x0F) | _c | (_r === 0 ? 4 : 0) | ((_r & 0x8000) ? 8 : 0);`;
          code = `{ ${emitRmwEA(ea, 1, () => ({ code: fn, resExpr: "_r" }))} }`;
          cyc = 8;
        }
      } else {
        const type = (op >> 3) & 3;
        const dreg = op & 7;
        const cntRaw = (op >> 9) & 7;
        const cntExpr = (op & 0x0020) ? `(c.d[${cntRaw}] & 63)` : `${cntRaw === 0 ? 8 : cntRaw}`;
        const { bits, mask, sign } = sz === 0
          ? { bits: 8, mask: 0xFF, sign: 0x80 }
          : (sz === 1 ? { bits: 16, mask: 0xFFFF, sign: 0x8000 } : { bits: 32, mask: 0xFFFFFFFF, sign: 0x80000000 });
        const writeBack = sz === 2
          ? `c.d[${dreg}] = _r | 0;`
          : `c.d[${dreg}] = (c.d[${dreg}] & ~${mask}) | (_r & ${mask});`;
        code = `{ const _cnt = ${cntExpr}; let _r = (c.d[${dreg}] & ${mask}) >>> 0; let _c = 0; let _v = 0; let _x = (c.sr >> 4) & 1; if (_cnt === 0) { ${type === 2 ? "_c = _x;" : ""} } else { for (let _i = 0; _i < _cnt; _i++) { ${
          type === 0 && isLeft ? `const _ms = (_r & ${sign}) ? 1 : 0; _c = _ms; _r = ((_r << 1) & ${mask}) >>> 0; if (((_r & ${sign}) ? 1 : 0) !== _ms) _v = 2;`
          : type === 0 ? `_c = _r & 1; const _ms = _r & ${sign}; _r = ((_r >>> 1) | _ms) >>> 0;`
          : type === 1 && isLeft ? `_c = (_r & ${sign}) ? 1 : 0; _r = ((_r << 1) & ${mask}) >>> 0;`
          : type === 1 ? `_c = _r & 1; _r = (_r >>> 1) >>> 0;`
          : type === 2 && isLeft ? `_c = (_r & ${sign}) ? 1 : 0; _r = (((_r << 1) | _x) & ${mask}) >>> 0; _x = _c;`
          : type === 2 ? `_c = _r & 1; _r = ((_r >>> 1) | (_x ? ${sign} : 0)) >>> 0; _x = _c;`
          : isLeft ? `_c = (_r & ${sign}) ? 1 : 0; _r = (((_r << 1) | _c) & ${mask}) >>> 0;`
          : `_c = _r & 1; _r = ((_r >>> 1) | (_c ? ${sign} : 0)) >>> 0;`
        } } } ${writeBack} const _nz = (_r === 0 ? 4 : 0) | ((_r & ${sign}) ? 8 : 0); ${
          type === 3
            ? `c.sr = (c.sr & ~0x0F) | _c | _nz;`
            : `c.sr = _cnt === 0 ? ((c.sr & ~0x0F) | _c | _nz) : ((c.sr & ~0x1F) | _c | _v | _nz | (_c << 4));`
        } }`;
        cyc = 8;
      }
    }

    if (code === null) {
      cpu.unimplementedOpcodes.set(op, pc);
      lines.push(`c.unresolvedJumps.add(${pc}); c.pc = ${cur}; c.cycles += 4; return;`);
      term = true;
      break;
    }

    lines.push(code);
    if (!term) {
      lines.push(`c.cycles += ${cyc};`);
      pc = cur;
    }
  }

  if (!term) {
    lines.push(`c.pc = ${pc};`);
  }

  const fn = new Function("c", lines.join("\n"));
  cpu.blocks.set(entryPc, fn);
  return fn;
}

export function attachLifter(cpu) {
  cpu.onMissingBlock = (c, pc) => liftBlockAt(c, pc);
}
