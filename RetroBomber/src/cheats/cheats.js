// Reverse-engineered M68k Cheats & Live HUD Reader for Neo Bomberman (neobombe)
import { liftBlockAt } from "../cpu/lifter.js";

function bcdByte(b) {
  return ((b >> 4) & 0xF) * 10 + (b & 0xF);
}

export class Cheats {
  constructor() {
    this.godMode = false;
    this.infiniteLives = false;
    this.maxFirepower = false;
    this.remoteDetonator = false;
    this._cpu = null;
    this._origDeathBlock = null;
  }

  isAnyOn() {
    return this.godMode || this.infiniteLives || this.maxFirepower || this.remoteDetonator;
  }

  resetFlags() {
    this.godMode = false;
    this.infiniteLives = false;
    this.maxFirepower = false;
    this.remoteDetonator = false;
  }

  attachCpu(cpu) {
    this._cpu = cpu;
    this._origDeathBlock = liftBlockAt(cpu, 0x014E9C);
    const orig = this._origDeathBlock;
    cpu.blocks.set(0x014E9C, (c) => {
      if (this.godMode) {
        // Restore alive/walking handler ($0135B8) and skip death sequence
        c.write32(c.a[4] & 0xFFFFFF, 0x000135B8);
        c.pc = 0x000135B8;
        c.cycles += 16;
        return;
      }
      orig(c);
    });
  }

  isInGame(cpu) {
    return cpu.ram[0xFDAF] === 2 && cpu.ram[0xE2F8] > 0 && cpu.read32(0x101580) !== 0;
  }

  readHud(cpu) {
    const inGame = this.isInGame(cpu);
    // 3-byte BCD score at $1015D9 (low), $1015DA (mid), $1015DB (high)
    const s0 = bcdByte(cpu.ram[0x15D9]);
    const s1 = bcdByte(cpu.ram[0x15DA]);
    const s2 = bcdByte(cpu.ram[0x15DB]);
    const score = (s2 * 10000 + s1 * 100 + s0) * 10;
    const lives = inGame ? Math.min(99, cpu.ram[0x15D8] + 1) : 0;
    const stage = inGame ? Math.max(1, cpu.ram[0xE2F1] || 1) : 1;
    return { inGame, score, lives, stage };
  }

  apply(cpu) {
    if (!this.isInGame(cpu)) return;
    if (this.infiniteLives && cpu.ram[0x15D8] < 9) {
      cpu.ram[0x15D8] = 9;
    }
    if (this.maxFirepower) {
      if (cpu.ram[0x15D5] < 8) cpu.ram[0x15D5] = 8; // Max Bombs
      if (cpu.ram[0x15D6] < 8) cpu.ram[0x15D6] = 8; // Max Flame
      if (cpu.ram[0x15D7] < 4) cpu.ram[0x15D7] = 4; // Max Speed
    }
    if (this.remoteDetonator) {
      cpu.ram[0x15D4] = 1;
    }
  }

  triggerStageClear(cpu) {
    if (!this.isInGame(cpu)) return false;
    // Advance stage index & grant clear bonus state
    cpu.ram[0xE2F1] = Math.min(25, (cpu.ram[0xE2F1] || 1) + 1);
    return true;
  }
}
