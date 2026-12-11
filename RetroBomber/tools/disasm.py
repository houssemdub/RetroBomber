#!/usr/bin/env python3
"""Recursive-descent Motorola 68000 disassembler & control-flow analyzer for Neo Geo ROMs."""

import struct
import sys
from collections import deque

CC_NAMES = [
    "T", "F", "HI", "LS", "CC", "CS", "NE", "EQ",
    "VC", "VS", "PL", "MI", "GE", "LT", "GT", "LE",
]

SIZE_NAMES = {0: "B", 1: "W", 2: "L"}


def swab16(data: bytes) -> bytes:
    out = bytearray(len(data))
    for i in range(0, len(data) - 1, 2):
        out[i] = data[i + 1]
        out[i + 1] = data[i]
    return bytes(out)


class Mem:
    def __init__(self, rom_p: bytes, bios: bytes):
        self.rom_p = rom_p
        self.bios = bios

    def u16(self, addr: int) -> int:
        addr &= 0xFFFFFF
        if addr < len(self.rom_p) - 1:
            return (self.rom_p[addr] << 8) | self.rom_p[addr + 1]
        if 0xC00000 <= addr < 0xC00000 + len(self.bios) - 1:
            off = addr - 0xC00000
            return (self.bios[off] << 8) | self.bios[off + 1]
        return 0

    def s16(self, addr: int) -> int:
        v = self.u16(addr)
        return v - 0x10000 if v >= 0x8000 else v

    def u32(self, addr: int) -> int:
        return (self.u16(addr) << 16) | self.u16(addr + 2)


def decode_ea(mem: Mem, mode: int, reg: int, size_bytes: int, pc: int):
    """Returns (text, next_pc, target_addr_or_None)."""
    if mode == 0:
        return f"D{reg}", pc, None
    if mode == 1:
        return f"A{reg}", pc, None
    if mode == 2:
        return f"(A{reg})", pc, None
    if mode == 3:
        return f"(A{reg})+", pc, None
    if mode == 4:
        return f"-(A{reg})", pc, None
    if mode == 5:
        d = mem.s16(pc)
        return f"({d},A{reg})", pc + 2, None
    if mode == 6:
        ext = mem.u16(pc)
        d = ext & 0xFF
        if d >= 0x80:
            d -= 0x100
        xtype = "A" if (ext & 0x8000) else "D"
        xreg = (ext >> 12) & 7
        xsz = "L" if (ext & 0x0800) else "W"
        return f"({d},A{reg},{xtype}{xreg}.{xsz})", pc + 2, None
    if mode == 7:
        if reg == 0:
            w = mem.s16(pc)
            addr = w & 0xFFFFFF
            return f"${addr:06X}.W", pc + 2, addr
        if reg == 1:
            addr = mem.u32(pc) & 0xFFFFFF
            return f"${addr:06X}.L", pc + 4, addr
        if reg == 2:
            d = mem.s16(pc)
            addr = (pc + d) & 0xFFFFFF
            return f"(${addr:06X},PC)", pc + 2, addr
        if reg == 3:
            ext = mem.u16(pc)
            d = ext & 0xFF
            if d >= 0x80:
                d -= 0x100
            xtype = "A" if (ext & 0x8000) else "D"
            xreg = (ext >> 12) & 7
            xsz = "L" if (ext & 0x0800) else "W"
            addr = (pc + d) & 0xFFFFFF
            return f"(${addr:06X},PC,{xtype}{xreg}.{xsz})", pc + 2, ("PCIDX", addr)
        if reg == 4:
            if size_bytes == 1:
                imm = mem.u16(pc) & 0xFF
                return f"#${imm:02X}", pc + 2, None
            if size_bytes == 2:
                imm = mem.u16(pc)
                return f"#${imm:04X}", pc + 2, None
            imm = mem.u32(pc)
            return f"#${imm:08X}", pc + 4, None
    return f"<?EA:{mode}:{reg}>", pc, None


def decode_insn(mem: Mem, pc: int):
    """Returns (mnemonic_str, next_pc, flow_kind, targets)
    flow_kind: 'seq', 'branch', 'cond_branch', 'jump', 'call', 'ret', 'unk'
    """
    op = mem.u16(pc)
    cur = pc + 2
    hi = (op >> 12) & 0xF

    # 0x0: Bit ops, MOVEP, Immediate ops
    if hi == 0:
        if op in (0x003C, 0x007C, 0x023C, 0x027C, 0x0A3C, 0x0A7C):
            names = {0x003C: "ORI #imm,CCR", 0x007C: "ORI #imm,SR",
                     0x023C: "ANDI #imm,CCR", 0x027C: "ANDI #imm,SR",
                     0x0A3C: "EORI #imm,CCR", 0x0A7C: "EORI #imm,SR"}
            imm = mem.u16(cur)
            return f"{names[op].replace('#imm', f'#${imm:04X}')}", cur + 2, "seq", []
        # Dynamic bit: 0000 rrr 1 tt mmm rrr
        if (op & 0x0100) != 0 and (op & 0x0038) == 0x0008:
            # MOVEP
            sz = "L" if (op & 0x0040) else "W"
            dreg = (op >> 9) & 7
            areg = op & 7
            disp = mem.s16(cur)
            if op & 0x0080:
                return f"MOVEP.{sz} D{dreg},({disp},A{areg})", cur + 2, "seq", []
            return f"MOVEP.{sz} ({disp},A{areg}),D{dreg}", cur + 2, "seq", []
        if (op & 0x0100) != 0:
            bops = ["BTST", "BCHG", "BCLR", "BSET"]
            bop = bops[(op >> 6) & 3]
            dreg = (op >> 9) & 7
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, 1, cur)
            return f"{bop} D{dreg},{ea}", cur, "seq", []
        # Static bit: 0000 1000 tt mmm rrr
        if (op & 0x0F00) == 0x0800:
            bops = ["BTST", "BCHG", "BCLR", "BSET"]
            bop = bops[(op >> 6) & 3]
            bit = mem.u16(cur) & 0xFF
            cur += 2
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, 1, cur)
            return f"{bop} #{bit},{ea}", cur, "seq", []
        # Immediate: ORI(0), ANDI(2), SUBI(4), ADDI(6), EORI(A), CMPI(C)
        imm_ops = {0x0000: "ORI", 0x0200: "ANDI", 0x0400: "SUBI", 0x0600: "ADDI", 0x0A00: "EORI", 0x0C00: "CMPI"}
        sub = op & 0x0E00
        sz = (op >> 6) & 3
        if sub in imm_ops and sz < 3:
            sbytes = 1 if sz == 0 else (2 if sz == 1 else 4)
            if sbytes <= 2:
                imm = mem.u16(cur) & (0xFF if sbytes == 1 else 0xFFFF)
                cur += 2
            else:
                imm = mem.u32(cur)
                cur += 4
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, sbytes, cur)
            return f"{imm_ops[sub]}.{SIZE_NAMES[sz]} #${imm:X},{ea}", cur, "seq", []
        return f"DC.W ${op:04X}", cur, "unk", []

    # 0x1, 0x2, 0x3: MOVE / MOVEA
    if hi in (1, 2, 3):
        sz_map = {1: ("B", 1), 3: ("W", 2), 2: ("L", 4)}
        sname, sbytes = sz_map[hi]
        dst_reg = (op >> 9) & 7
        dst_mode = (op >> 6) & 7
        src_mode = (op >> 3) & 7
        src_reg = op & 7
        src, cur, _ = decode_ea(mem, src_mode, src_reg, sbytes, cur)
        dst, cur, _ = decode_ea(mem, dst_mode, dst_reg, sbytes, cur)
        mn = "MOVEA" if dst_mode == 1 else "MOVE"
        return f"{mn}.{sname} {src},{dst}", cur, "seq", []

    # 0x4: Miscellaneous
    if hi == 4:
        if op == 0x4E70:
            return "RESET", cur, "seq", []
        if op == 0x4E71:
            return "NOP", cur, "seq", []
        if op == 0x4E72:
            imm = mem.u16(cur)
            return f"STOP #${imm:04X}", cur + 2, "seq", []
        if op == 0x4E73:
            return "RTE", cur, "ret", []
        if op == 0x4E75:
            return "RTS", cur, "ret", []
        if op == 0x4E76:
            return "TRAPV", cur, "seq", []
        if op == 0x4E77:
            return "RTR", cur, "ret", []
        if op == 0x4AFC:
            return "ILLEGAL", cur, "ret", []
        if (op & 0xFFF0) == 0x4E40:
            return f"TRAP #{op & 0xF}", cur, "seq", []
        if (op & 0xFFF8) == 0x4E50:
            d = mem.s16(cur)
            return f"LINK A{op & 7},#{d}", cur + 2, "seq", []
        if (op & 0xFFF8) == 0x4E58:
            return f"UNLK A{op & 7}", cur, "seq", []
        if (op & 0xFFF0) == 0x4E60:
            if op & 8:
                return f"MOVE USP,A{op & 7}", cur, "seq", []
            return f"MOVE A{op & 7},USP", cur, "seq", []
        if (op & 0xFFF8) == 0x4840:
            return f"SWAP D{op & 7}", cur, "seq", []
        if (op & 0xFFB8) == 0x4880:
            sz = "L" if (op & 0x0040) else "W"
            return f"EXT.{sz} D{op & 7}", cur, "seq", []
        if (op & 0xFFC0) == 0x4EC0:
            ea, cur, tgt = decode_ea(mem, (op >> 3) & 7, op & 7, 4, cur)
            tgts = [tgt] if isinstance(tgt, int) else ([tgt] if tgt else [])
            return f"JMP {ea}", cur, "jump", tgts
        if (op & 0xFFC0) == 0x4E80:
            ea, cur, tgt = decode_ea(mem, (op >> 3) & 7, op & 7, 4, cur)
            tgts = [tgt] if isinstance(tgt, int) else []
            return f"JSR {ea}", cur, "call", tgts
        if (op & 0xF1C0) == 0x41C0:
            areg = (op >> 9) & 7
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, 4, cur)
            return f"LEA {ea},A{areg}", cur, "seq", []
        if (op & 0xF1C0) == 0x4180:
            dreg = (op >> 9) & 7
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, 2, cur)
            return f"CHK.W {ea},D{dreg}", cur, "seq", []
        if (op & 0xFB80) == 0x4880 and ((op >> 3) & 7) >= 2:
            mask = mem.u16(cur)
            cur += 2
            sz = "L" if (op & 0x0040) else "W"
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, 2, cur)
            if op & 0x0400:
                return f"MOVEM.{sz} {ea},#${mask:04X}", cur, "seq", []
            return f"MOVEM.{sz} #${mask:04X},{ea}", cur, "seq", []
        if (op & 0xFFC0) == 0x40C0:
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, 2, cur)
            return f"MOVE SR,{ea}", cur, "seq", []
        if (op & 0xFFC0) == 0x44C0:
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, 2, cur)
            return f"MOVE {ea},CCR", cur, "seq", []
        if (op & 0xFFC0) == 0x46C0:
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, 2, cur)
            return f"MOVE {ea},SR", cur, "seq", []
        if (op & 0xFFC0) == 0x4840:
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, 4, cur)
            return f"PEA {ea}", cur, "seq", []
        if (op & 0xFFC0) == 0x4800:
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, 1, cur)
            return f"NBCD {ea}", cur, "seq", []
        if (op & 0xFFC0) == 0x4AC0:
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, 1, cur)
            return f"TAS {ea}", cur, "seq", []
        # NEGX(0), CLR(2), NEG(4), NOT(6), TST(A)
        one_ops = {0x4000: "NEGX", 0x4200: "CLR", 0x4400: "NEG", 0x4600: "NOT", 0x4A00: "TST"}
        sub = op & 0xFF00
        sz = (op >> 6) & 3
        if sub in one_ops and sz < 3:
            sbytes = 1 if sz == 0 else (2 if sz == 1 else 4)
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, sbytes, cur)
            return f"{one_ops[sub]}.{SIZE_NAMES[sz]} {ea}", cur, "seq", []
        return f"DC.W ${op:04X}", cur, "unk", []

    # 0x5: ADDQ / SUBQ / Scc / DBcc
    if hi == 5:
        sz = (op >> 6) & 3
        if sz == 3:
            cc = CC_NAMES[(op >> 8) & 0xF]
            if (op & 0x0038) == 0x0008:
                d = mem.s16(cur)
                tgt = (cur + d) & 0xFFFFFF
                return f"DB{cc} D{op & 7},${tgt:06X}", cur + 2, "cond_branch", [tgt]
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, 1, cur)
            return f"S{cc} {ea}", cur, "seq", []
        q = (op >> 9) & 7
        if q == 0:
            q = 8
        mn = "SUBQ" if (op & 0x0100) else "ADDQ"
        sbytes = 1 if sz == 0 else (2 if sz == 1 else 4)
        ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, sbytes, cur)
        return f"{mn}.{SIZE_NAMES[sz]} #{q},{ea}", cur, "seq", []

    # 0x6: BRA / BSR / Bcc
    if hi == 6:
        cond = (op >> 8) & 0xF
        d8 = op & 0xFF
        if d8 == 0:
            d = mem.s16(cur)
            tgt = (cur + d) & 0xFFFFFF
            cur += 2
            suf = ".W"
        else:
            d = d8 - 0x100 if d8 >= 0x80 else d8
            tgt = (cur + d) & 0xFFFFFF
            suf = ".S"
        if cond == 0:
            return f"BRA{suf} ${tgt:06X}", cur, "jump", [tgt]
        if cond == 1:
            return f"BSR{suf} ${tgt:06X}", cur, "call", [tgt]
        return f"B{CC_NAMES[cond]}{suf} ${tgt:06X}", cur, "cond_branch", [tgt]

    # 0x7: MOVEQ
    if hi == 7 and (op & 0x0100) == 0:
        dreg = (op >> 9) & 7
        imm = op & 0xFF
        if imm >= 0x80:
            imm -= 0x100
        return f"MOVEQ #{imm},D{dreg}", cur, "seq", []

    # 0x8: OR / DIVU / DIVS / SBCD
    if hi == 8:
        opm = (op >> 6) & 7
        if opm in (3, 7):
            mn = "DIVS" if opm == 7 else "DIVU"
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, 2, cur)
            return f"{mn}.W {ea},D{(op >> 9) & 7}", cur, "seq", []
        if (op & 0x01F0) == 0x0100:
            rx, ry = (op >> 9) & 7, op & 7
            if op & 8:
                return f"SBCD -(A{ry}),-(A{rx})", cur, "seq", []
            return f"SBCD D{ry},D{rx}", cur, "seq", []
        sz = opm & 3
        sbytes = 1 if sz == 0 else (2 if sz == 1 else 4)
        ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, sbytes, cur)
        dreg = (op >> 9) & 7
        if opm >= 4:
            return f"OR.{SIZE_NAMES[sz]} D{dreg},{ea}", cur, "seq", []
        return f"OR.{SIZE_NAMES[sz]} {ea},D{dreg}", cur, "seq", []

    # 0x9, 0xD: SUB / SUBA / SUBX, ADD / ADDA / ADDX
    if hi in (9, 13):
        base = "SUB" if hi == 9 else "ADD"
        opm = (op >> 6) & 7
        reg = (op >> 9) & 7
        if opm in (3, 7):
            sz = "L" if opm == 7 else "W"
            sbytes = 4 if opm == 7 else 2
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, sbytes, cur)
            return f"{base}A.{sz} {ea},A{reg}", cur, "seq", []
        if (op & 0x0130) == 0x0100 and ((op >> 3) & 7) in (0, 1):
            sz = (op >> 6) & 3
            if sz < 3:
                ry = op & 7
                if op & 8:
                    return f"{base}X.{SIZE_NAMES[sz]} -(A{ry}),-(A{reg})", cur, "seq", []
                return f"{base}X.{SIZE_NAMES[sz]} D{ry},D{reg}", cur, "seq", []
        sz = opm & 3
        sbytes = 1 if sz == 0 else (2 if sz == 1 else 4)
        ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, sbytes, cur)
        if opm >= 4:
            return f"{base}.{SIZE_NAMES[sz]} D{reg},{ea}", cur, "seq", []
        return f"{base}.{SIZE_NAMES[sz]} {ea},D{reg}", cur, "seq", []

    # 0xB: CMP / CMPA / CMPM / EOR
    if hi == 11:
        opm = (op >> 6) & 7
        reg = (op >> 9) & 7
        if opm in (3, 7):
            sz = "L" if opm == 7 else "W"
            sbytes = 4 if opm == 7 else 2
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, sbytes, cur)
            return f"CMPA.{sz} {ea},A{reg}", cur, "seq", []
        if opm >= 4 and (op & 0x0038) == 0x0008:
            sz = opm & 3
            return f"CMPM.{SIZE_NAMES[sz]} (A{op & 7})+,(A{reg})+", cur, "seq", []
        sz = opm & 3
        sbytes = 1 if sz == 0 else (2 if sz == 1 else 4)
        ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, sbytes, cur)
        if opm >= 4:
            return f"EOR.{SIZE_NAMES[sz]} D{reg},{ea}", cur, "seq", []
        return f"CMP.{SIZE_NAMES[sz]} {ea},D{reg}", cur, "seq", []

    # 0xC: AND / MULU / MULS / ABCD / EXG
    if hi == 12:
        opm = (op >> 6) & 7
        reg = (op >> 9) & 7
        if opm in (3, 7):
            mn = "MULS" if opm == 7 else "MULU"
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, 2, cur)
            return f"{mn}.W {ea},D{reg}", cur, "seq", []
        if (op & 0x01F0) == 0x0100:
            ry = op & 7
            if op & 8:
                return f"ABCD -(A{ry}),-(A{reg})", cur, "seq", []
            return f"ABCD D{ry},D{reg}", cur, "seq", []
        if (op & 0x0130) == 0x0100 and opm in (5, 6):
            ry = op & 7
            mode = (op >> 3) & 0x1F
            if mode == 8:
                return f"EXG D{reg},D{ry}", cur, "seq", []
            if mode == 9:
                return f"EXG A{reg},A{ry}", cur, "seq", []
            if mode == 17:
                return f"EXG D{reg},A{ry}", cur, "seq", []
        sz = opm & 3
        sbytes = 1 if sz == 0 else (2 if sz == 1 else 4)
        ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, sbytes, cur)
        if opm >= 4:
            return f"AND.{SIZE_NAMES[sz]} D{reg},{ea}", cur, "seq", []
        return f"AND.{SIZE_NAMES[sz]} {ea},D{reg}", cur, "seq", []

    # 0xE: Shifts / Rotates
    if hi == 14:
        sz = (op >> 6) & 3
        sh_names = ["AS", "LS", "ROX", "RO"]
        dr = "L" if (op & 0x0100) else "R"
        if sz == 3:
            mn = sh_names[(op >> 9) & 3] + dr
            ea, cur, _ = decode_ea(mem, (op >> 3) & 7, op & 7, 2, cur)
            return f"{mn}.W {ea}", cur, "seq", []
        mn = sh_names[(op >> 3) & 3] + dr
        cnt = (op >> 9) & 7
        if op & 0x0020:
            src = f"D{cnt}"
        else:
            src = f"#{8 if cnt == 0 else cnt}"
        return f"{mn}.{SIZE_NAMES[sz]} {src},D{op & 7}", cur, "seq", []

    return f"DC.W ${op:04X}", cur, "unk", []


def trace_cfg(mem: Mem, seeds: list[int]):
    visited = set()
    blocks = {}
    unk = []
    q = deque(seeds)
    while q:
        entry = q.popleft() & 0xFFFFFF
        if entry in visited:
            continue
        if not (entry < len(mem.rom_p) or 0xC00000 <= entry < 0xC00000 + len(mem.bios)):
            continue
        pc = entry
        insns = []
        while pc not in visited:
            visited.add(pc)
            mn, nxt, flow, tgts = decode_insn(mem, pc)
            insns.append((pc, mn))
            if flow == "unk":
                unk.append((pc, mn))
                break
            for t in tgts:
                if isinstance(t, int):
                    q.append(t)
            if flow == "call":
                q.append(nxt)
                break
            if flow == "cond_branch":
                q.append(nxt)
                break
            if flow in ("jump", "ret"):
                break
            pc = nxt
        if insns:
            blocks[entry] = insns
    return blocks, unk


def main():
    p_raw = open("neobombe/093-p1.p1", "rb").read()
    b_raw = open("neopen.sp1", "rb").read()
    mem = Mem(swab16(p_raw), swab16(b_raw))

    seeds = [
        mem.u32(0xC00004),  # BIOS Reset
        mem.u32(0xC00064),  # BIOS VBlank
        mem.u32(0xC00068),  # BIOS HBlank
        mem.u32(0x000064),  # Cart VBlank
        mem.u32(0x000068),  # Cart HBlank
        0x000122,           # USER
        0x000128,           # PLAYER_START
        0x00012E,           # DEMO_END
        0x000134,           # COIN_SOUND
    ]
    blocks, unk = trace_cfg(mem, seeds)
    print(f"Traced {len(blocks)} basic blocks, {sum(len(v) for v in blocks.values())} insns, {len(unk)} unknown opcodes")
    if unk:
        print("Unknown samples:", [(f"${a:06X}", m) for a, m in unk[:15]])

    for addr in [0x000700, 0x000740, 0x00075C, 0x0007B4]:
        if addr in blocks:
            print(f"\n--- Block ${addr:06X} ---")
            for ipc, mn in blocks[addr][:30]:
                print(f"  ${ipc:06X}: {mn}")


if __name__ == "__main__":
    main()
