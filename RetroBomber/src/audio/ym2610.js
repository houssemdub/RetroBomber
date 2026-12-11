// Yamaha YM2610 (OPNB) Synthesizer: 4 FM + 3 SSG + 6 ADPCM-A + 1 ADPCM-B + Timers A/B

const ADPCM_A_STEPS = new Int16Array([
  16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66,
  73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307,
  337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552,
]);
const ADPCM_A_STEP_INC = new Int8Array([-1, -1, -1, -1, 2, 5, 7, 9]);

const ADPCM_B_STEPS = new Int32Array([
  57, 57, 57, 57, 77, 102, 128, 153,
  57, 57, 57, 57, 77, 102, 128, 153,
]);

export class Ym2610 {
  constructor(vRom) {
    this.vRom = vRom || new Uint8Array(0);
    this.regsA = new Uint8Array(256);
    this.regsB = new Uint8Array(256);
    this.addrA = 0;
    this.addrB = 0;
    this.status0 = 0;
    this.status1 = 0;

    // Timers (in 44.1kHz samples / CPU ticks)
    this.timerAVal = 0;
    this.timerACnt = 0;
    this.timerBVal = 0;
    this.timerBCnt = 0;
    this.timerCtrl = 0;

    // SSG (3 tone + noise)
    this.ssgPhase = new Float64Array(3);
    this.ssgOut = new Int8Array([1, 1, 1]);
    this.noiseSeed = 1;
    this.noisePhase = 0;

    // 4 FM channels (mapped from ch 1,2 on port A and 5,6 on port B)
    this.fm = Array.from({ length: 4 }, () => ({
      freq: 0, block: 0, keyOn: false,
      phase: new Float64Array(4),
      env: new Float32Array(4),
      tl: new Float32Array(4).fill(1.0),
      mul: new Float32Array(4).fill(1.0),
      ar: new Float32Array(4).fill(0.05),
      dr: new Float32Array(4).fill(0.002),
      sl: new Float32Array(4).fill(0.5),
      rr: new Float32Array(4).fill(0.01),
      algo: 0, pan: 3,
    }));

    // 6 ADPCM-A channels
    this.adpcmA = Array.from({ length: 6 }, () => ({
      active: false, start: 0, end: 0, pos: 0, nibble: 0,
      acc: 0, stepIdx: 0, phase: 0, vol: 1.0,
    }));

    // 1 ADPCM-B channel
    this.adpcmB = {
      active: false, repeat: false, start: 0, end: 0, pos: 0, nibble: 0,
      acc: 0, step: 127, phase: 0, deltaN: 0, vol: 1.0,
    };

    this.irqPending = false;
  }

  readStatus0() {
    return this.status0 & 0x83;
  }

  readStatus1() {
    return this.status1 & 0x3F;
  }

  writeAddrA(v) { this.addrA = v & 0xFF; }
  writeAddrB(v) { this.addrB = v & 0xFF; }

  writeDataA(v) {
    v &= 0xFF;
    const r = this.addrA;
    this.regsA[r] = v;

    if (r === 0x24) {
      this.timerAVal = (this.timerAVal & 0x03) | (v << 2);
    } else if (r === 0x25) {
      this.timerAVal = (this.timerAVal & 0x3FC) | (v & 3);
    } else if (r === 0x26) {
      this.timerBVal = v;
    } else if (r === 0x27) {
      if (v & 0x10) this.status0 &= ~1;
      if (v & 0x20) this.status0 &= ~2;
      if ((v & 1) && !(this.timerCtrl & 1)) this.timerACnt = (1024 - this.timerAVal) * 0.8;
      if ((v & 2) && !(this.timerCtrl & 2)) this.timerBCnt = (256 - this.timerBVal) * 12.8;
      this.timerCtrl = v;
      this.irqPending = (this.status0 & 3) !== 0;
    } else if (r === 0x28) {
      // FM Key On/Off
      const chRaw = v & 7;
      const chIdx = chRaw === 1 ? 0 : (chRaw === 2 ? 1 : (chRaw === 5 ? 2 : (chRaw === 6 ? 3 : -1)));
      if (chIdx >= 0) {
        const on = (v & 0xF0) !== 0;
        const ch = this.fm[chIdx];
        if (on && !ch.keyOn) {
          ch.env.fill(0.01);
        }
        ch.keyOn = on;
      }
    } else if (r >= 0x10 && r <= 0x1B) {
      this._writeAdpcmB(r, v);
    } else if (r >= 0x30 && r <= 0xB6) {
      this._writeFmReg(0, r, v);
    }
  }

  writeDataB(v) {
    v &= 0xFF;
    const r = this.addrB;
    this.regsB[r] = v;

    if (r <= 0x2F) {
      this._writeAdpcmA(r, v);
    } else if (r >= 0x30 && r <= 0xB6) {
      this._writeFmReg(1, r, v);
    }
  }

  _writeFmReg(port, r, v) {
    const chOff = r & 3;
    if (chOff !== 1 && chOff !== 2) return;
    const chIdx = port * 2 + (chOff - 1);
    const ch = this.fm[chIdx];
    const op = (r >> 2) & 3;

    if (r >= 0x30 && r <= 0x3F) {
      const mul = v & 0xF;
      ch.mul[op] = mul === 0 ? 0.5 : mul;
    } else if (r >= 0x40 && r <= 0x4F) {
      ch.tl[op] = Math.pow(10, -((v & 0x7F) * 0.75) / 20);
    } else if (r >= 0x50 && r <= 0x5F) {
      const ar = v & 0x1F;
      ch.ar[op] = ar === 0 ? 0 : Math.min(1, 0.002 * Math.pow(1.22, ar));
    } else if (r >= 0x60 && r <= 0x6F) {
      const dr = v & 0x1F;
      ch.dr[op] = dr === 0 ? 0 : Math.min(0.2, 0.0002 * Math.pow(1.2, dr));
    } else if (r >= 0x80 && r <= 0x8F) {
      const sl = (v >> 4) & 0xF;
      const rr = v & 0xF;
      ch.sl[op] = 1.0 - sl / 16.0;
      ch.rr[op] = Math.min(0.5, 0.001 * Math.pow(1.35, rr));
    } else if (r >= 0xA0 && r <= 0xA2) {
      const regs = port === 0 ? this.regsA : this.regsB;
      const hi = regs[r + 4];
      ch.freq = ((hi & 7) << 8) | v;
      ch.block = (hi >> 3) & 7;
    } else if (r >= 0xA4 && r <= 0xA6) {
      const regs = port === 0 ? this.regsA : this.regsB;
      const lo = regs[r - 4];
      ch.freq = ((v & 7) << 8) | lo;
      ch.block = (v >> 3) & 7;
    } else if (r >= 0xB0 && r <= 0xB3) {
      ch.algo = v & 7;
    }
  }

  _writeAdpcmA(r, v) {
    if (r === 0x00) {
      const dump = (v & 0x80) !== 0;
      for (let i = 0; i < 6; i++) {
        if (v & (1 << i)) {
          const ch = this.adpcmA[i];
          if (dump) {
            ch.active = false;
            this.status1 &= ~(1 << i);
          } else {
            ch.active = true;
            ch.pos = ch.start;
            ch.nibble = 0;
            ch.acc = 0;
            ch.stepIdx = 0;
          }
        }
      }
      return;
    }
    const chIdx = r & 7;
    if (chIdx >= 6) return;
    const ch = this.adpcmA[chIdx];
    const base = r & 0xF8;
    if (base === 0x08) ch.vol = (v & 0x1F) / 31.0;
    else if (base === 0x10) ch.start = (ch.start & 0xFF0000) | (v << 8);
    else if (base === 0x18) ch.start = (ch.start & 0x00FF00) | (v << 16);
    else if (base === 0x20) ch.end = (ch.end & 0xFF0000) | (v << 8) | 0xFF;
    else if (base === 0x28) ch.end = (ch.end & 0x00FF00) | (v << 16) | 0xFF;
  }

  _writeAdpcmB(r, v) {
    const b = this.adpcmB;
    if (r === 0x10) {
      if (v & 0x01) { b.active = false; b.pos = b.start; b.acc = 0; b.step = 127; }
      if (v & 0x80) { b.active = true; b.pos = b.start; b.nibble = 0; b.acc = 0; b.step = 127; }
      b.repeat = (v & 0x10) !== 0;
    } else if (r === 0x12) b.start = (b.start & 0xFF0000) | (v << 8);
    else if (r === 0x13) b.start = (b.start & 0x00FF00) | (v << 16);
    else if (r === 0x14) b.end = (b.end & 0xFF0000) | (v << 8) | 0xFF;
    else if (r === 0x15) b.end = (b.end & 0x00FF00) | (v << 16) | 0xFF;
    else if (r === 0x19) b.deltaN = (b.deltaN & 0xFF00) | v;
    else if (r === 0x1A) b.deltaN = (b.deltaN & 0x00FF) | (v << 8);
    else if (r === 0x1B) b.vol = v / 255.0;
  }

  tickTimers(samples) {
    if (this.timerCtrl & 1) {
      this.timerACnt -= samples;
      if (this.timerACnt <= 0) {
        this.timerACnt += Math.max(1, (1024 - this.timerAVal) * 0.8);
        if (this.timerCtrl & 4) this.status0 |= 1;
      }
    }
    if (this.timerCtrl & 2) {
      this.timerBCnt -= samples;
      if (this.timerBCnt <= 0) {
        this.timerBCnt += Math.max(1, (256 - this.timerBVal) * 12.8);
        if (this.timerCtrl & 8) this.status0 |= 2;
      }
    }
    this.irqPending = (this.status0 & 3) !== 0;
  }

  stepSample() {
    this.tickTimers(1);
    let mix = 0;

    // 1. SSG (3 channels)
    const regs = this.regsA;
    const mixer = regs[7];
    const noisePeriod = Math.max(1, (regs[6] & 0x1F) * 2);
    this.noisePhase += 125000 / 44100;
    if (this.noisePhase >= noisePeriod) {
      this.noisePhase -= noisePeriod;
      const bit = ((this.noiseSeed ^ (this.noiseSeed >> 3)) & 1);
      this.noiseSeed = (this.noiseSeed >> 1) | (bit << 16);
    }
    const noiseBit = this.noiseSeed & 1;

    for (let ch = 0; ch < 3; ch++) {
      const period = ((regs[ch * 2 + 1] & 0x0F) << 8) | regs[ch * 2];
      if (period > 0) {
        this.ssgPhase[ch] += 125000 / 44100;
        if (this.ssgPhase[ch] >= period) {
          this.ssgPhase[ch] %= period;
          this.ssgOut[ch] ^= 1;
        }
      }
      const toneEn = ((mixer >> ch) & 1) === 0;
      const noiseEn = ((mixer >> (ch + 3)) & 1) === 0;
      const out = (toneEn ? this.ssgOut[ch] : 1) & (noiseEn ? noiseBit : 1);
      const vol = regs[8 + ch] & 0x0F;
      if (vol > 0) {
        const amp = Math.pow(2, (vol - 15) * 0.5) * 0.08;
        mix += out ? amp : -amp;
      }
    }

    // 2. FM (4 channels)
    const TWO_PI = Math.PI * 2;
    for (let i = 0; i < 4; i++) {
      const ch = this.fm[i];
      if (!ch.keyOn && ch.env[3] <= 0.001) continue;
      const baseHz = (ch.freq * 8000000) / (144 * (1 << (21 - ch.block)));
      const inc = (baseHz * TWO_PI) / 44100;
      for (let op = 0; op < 4; op++) {
        ch.phase[op] = (ch.phase[op] + inc * ch.mul[op]) % TWO_PI;
        if (ch.keyOn) {
          ch.env[op] = Math.min(1, ch.env[op] + ch.ar[op] * 0.15);
          if (ch.env[op] > ch.sl[op]) ch.env[op] = Math.max(ch.sl[op], ch.env[op] - ch.dr[op]);
        } else {
          ch.env[op] = Math.max(0, ch.env[op] - ch.rr[op]);
        }
      }
      const mod = Math.sin(ch.phase[0]) * ch.env[0] * ch.tl[0] * 2.0;
      const car = Math.sin(ch.phase[3] + mod) * ch.env[3] * ch.tl[3];
      mix += car * 0.12;
    }

    // 3. ADPCM-A (6 channels @ 18.5 kHz)
    if (this.vRom.length > 0) {
      for (let i = 0; i < 6; i++) {
        const ch = this.adpcmA[i];
        if (!ch.active) continue;
        ch.phase += 18500 / 44100;
        if (ch.phase >= 1) {
          ch.phase -= 1;
          if (ch.pos > ch.end || ch.pos >= this.vRom.length) {
            ch.active = false;
            continue;
          }
          const byte = this.vRom[ch.pos];
          const nib = ch.nibble === 0 ? (byte >> 4) & 0xF : (byte & 0xF);
          ch.nibble ^= 1;
          if (ch.nibble === 0) ch.pos++;
          const step = ADPCM_A_STEPS[ch.stepIdx];
          let diff = (step >> 3);
          if (nib & 1) diff += step >> 2;
          if (nib & 2) diff += step >> 1;
          if (nib & 4) diff += step;
          if (nib & 8) diff = -diff;
          ch.acc = Math.max(-2048, Math.min(2047, ch.acc + diff));
          ch.stepIdx = Math.max(0, Math.min(48, ch.stepIdx + ADPCM_A_STEP_INC[nib & 7]));
        }
        mix += (ch.acc / 2048.0) * ch.vol * 0.18;
      }

      // 4. ADPCM-B
      const b = this.adpcmB;
      if (b.active && b.deltaN > 0) {
        const rate = (b.deltaN * 55500) / 65536;
        b.phase += rate / 44100;
        while (b.phase >= 1) {
          b.phase -= 1;
          if (b.pos > b.end || b.pos >= this.vRom.length) {
            if (b.repeat) { b.pos = b.start; b.nibble = 0; b.acc = 0; b.step = 127; }
            else { b.active = false; break; }
          }
          const byte = this.vRom[b.pos];
          const nib = b.nibble === 0 ? (byte >> 4) & 0xF : (byte & 0xF);
          b.nibble ^= 1;
          if (b.nibble === 0) b.pos++;
          let delta = ((nib & 7) * 2 + 1) * b.step / 8;
          if (nib & 8) delta = -delta;
          b.acc = Math.max(-32768, Math.min(32767, b.acc + delta));
          b.step = Math.max(127, Math.min(24576, (b.step * ADPCM_B_STEPS[nib]) >> 6));
        }
        mix += (b.acc / 32768.0) * b.vol * 0.25;
      }
    }

    return Math.max(-1, Math.min(1, mix * 2.5));
  }
}
