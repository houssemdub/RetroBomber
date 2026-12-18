// Reverse-engineered M68k Cheats & Live HUD Reader for Neo Bomberman (neobombe)
import { liftBlockAt } from "../cpu/lifter.js";

const ROM_DEATH_HANDLER = 0x014E9C;
const ROM_ALIVE_HANDLER = 0x000135B8;
const ROM_STAGE_CLEAR_HANDLER = 0x00007A04;

const RAM_GAME_MODE = 0xFDAF;
const RAM_ACTIVE_PLAYERS = 0xE2F8;
const ADDR_P1_PTR = 0x10449E;
const ADDR_STAGE_OBJ = 0x100080;
const ADDR_WORLD = 0x1000E0;
const ADDR_AREA = 0x1000E1;

const OFF_REMOTE_DETONATOR = 0x54;
const OFF_MAX_BOMBS = 0x55;
const OFF_MAX_FLAME = 0x56;
const OFF_MAX_SPEED = 0x57;
const OFF_LIVES = 0x58;
const OFF_SCORE_LOW = 0x59;
const OFF_SCORE_MID = 0x5A;
const OFF_SCORE_HIGH = 0x5B;
const OFF_INVINCIBLE = 0x5F;

function bcdByte(b) {
  const hi = (b >> 4) & 0xF;
  const lo = b & 0xF;
  if (hi > 9 || lo > 9) return 0;
  return hi * 10 + lo;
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
    this._origDeathBlock = liftBlockAt(cpu, ROM_DEATH_HANDLER);
    const orig = this._origDeathBlock;
    const hook = (c) => {
      if (this.godMode) {
        // Restore alive/walking handler ($0135B8) and skip death sequence
        c.write32(c.a[4] & 0xFFFFFF, ROM_ALIVE_HANDLER);
        c.pc = ROM_ALIVE_HANDLER;
        c.cycles += 16;
        return;
      }
      orig(c);
    };
    cpu.blocks.set(ROM_DEATH_HANDLER, hook);
    if (cpu._blockPages) {
      const page = cpu._blockPages[ROM_DEATH_HANDLER >>> 12];
      if (page) page[ROM_DEATH_HANDLER & 0xFFF] = hook;
    }
  }

  _getP1(cpu) {
    if (cpu.ram[RAM_GAME_MODE] === 0 || cpu.ram[RAM_ACTIVE_PLAYERS] === 0) return 0;
    const p1 = cpu.read32(ADDR_P1_PTR);
    if (p1 < 0x100000 || p1 >= 0x110000 || cpu.read32(p1) === 0) return 0;
    return p1;
  }

  isInGame(cpu) {
    return this._getP1(cpu) !== 0;
  }

  readHud(cpu) {
    const p1 = this._getP1(cpu);
    const inGame = p1 !== 0;
    if (!inGame) {
      return { inGame: false, score: 0, lives: 0, stage: 1, stageLabel: "1-1" };
    }
    // 3-byte BCD score at p1 + $59 (low), $5A (mid), $5B (high)
    const s0 = bcdByte(cpu.read8(p1 + OFF_SCORE_LOW));
    const s1 = bcdByte(cpu.read8(p1 + OFF_SCORE_MID));
    const s2 = bcdByte(cpu.read8(p1 + OFF_SCORE_HIGH));
    const score = (s2 * 10000 + s1 * 100 + s0) * 10;
    const lives = Math.min(99, cpu.read8(p1 + OFF_LIVES));
    const world = (cpu.read8(ADDR_WORLD) & 0xFF) + 1;
    const area = (cpu.read8(ADDR_AREA) & 0xFF) + 1;
    const stage = (world - 1) * 8 + area;
    return { inGame, score, lives, stage, stageLabel: `${world}-${area}` };
  }

  apply(cpu) {
    const p1 = this._getP1(cpu);
    if (!p1) return;
    if (this.godMode) {
      cpu.write8(p1 + OFF_INVINCIBLE, cpu.read8(p1 + OFF_INVINCIBLE) | 0x80);
    }
    if (this.infiniteLives && cpu.read8(p1 + OFF_LIVES) < 9) {
      cpu.write8(p1 + OFF_LIVES, 9);
    }
    if (this.maxFirepower) {
      if (cpu.read8(p1 + OFF_MAX_BOMBS) < 8) cpu.write8(p1 + OFF_MAX_BOMBS, 8);
      if (cpu.read8(p1 + OFF_MAX_FLAME) < 8) cpu.write8(p1 + OFF_MAX_FLAME, 8);
      if (cpu.read8(p1 + OFF_MAX_SPEED) < 4) cpu.write8(p1 + OFF_MAX_SPEED, 4);
    }
    if (this.remoteDetonator) {
      cpu.write8(p1 + OFF_REMOTE_DETONATOR, 1);
    }
  }

  triggerStageClear(cpu) {
    if (!this.isInGame(cpu)) return false;
    const handler = cpu.read32(ADDR_STAGE_OBJ);
    if (handler < 0x000076E0 || handler > 0x00007790) return false;
    cpu.write32(ADDR_STAGE_OBJ, ROM_STAGE_CLEAR_HANDLER);
    return true;
  }
}
