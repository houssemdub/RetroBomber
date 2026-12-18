// Neo Geo Audio Processing Unit (Z80 + YM2610 + Web Audio AudioWorklet/ScriptProcessor + Ring Buffer)
import { Ym2610 } from "./ym2610.js";
import { Z80Cpu } from "./z80.js";

const SAMPLE_RATE = 44100;
const RING_SIZE = 8192;

export class NeoApu {
  constructor() {
    this.ym = new Ym2610(new Uint8Array(0));
    this.z80 = new Z80Cpu(new Uint8Array(0), this.ym, (v) => { this.m68kReply = v; });
    this.m68kReply = 0x01;

    this.ring = new Float32Array(RING_SIZE);
    this.writePos = 0;
    this.readPos = 0;
    this.sampleAccum = 0;
    this.z80CyclesAccum = 0;
    this.lastSample = 0;

    this.ctx = null;
    this.gain = null;
    this.volume = 0.45;
    this.muted = false;
  }

  loadRoms(mRom, vRom) {
    this.ym = new Ym2610(vRom);
    this.z80 = new Z80Cpu(mRom, this.ym, (v) => { this.m68kReply = v; });
    this.m68kReply = 0x01;
  }

  reset() {
    this.z80.reset();
    this.m68kReply = 0x01;
    this.writePos = 0;
    this.readPos = 0;
    this.sampleAccum = 0;
    this.z80CyclesAccum = 0;
    this.lastSample = 0;
  }

  writeM68kCmd(val) {
    val &= 0xFF;
    this.z80.soundCmd = val;
    this.z80.nmiPending = true;
    // Fast handshake for BIOS slot/reset commands if Z80 hasn't replied yet
    if (val === 0x01 || val === 0x03) {
      this.m68kReply = val;
    }
  }

  readM68kReply() {
    return this.m68kReply & 0xFF;
  }

  stepScanline(m68kCycles) {
    // Z80 runs at 4 MHz (1/3 of 12 MHz M68k)
    this.z80CyclesAccum += m68kCycles / 3;
    while (this.z80CyclesAccum > 0) {
      const cyc = this.z80.step();
      this.z80CyclesAccum -= cyc;
    }

    // Generate 44.1 kHz samples (~2.78 samples per scanline at 60*264 Hz)
    this.sampleAccum += (SAMPLE_RATE * m68kCycles) / 12000000;
    while (this.sampleAccum >= 1) {
      this.sampleAccum -= 1;
      const s = this.ym.stepSample();
      const next = (this.writePos + 1) & (RING_SIZE - 1);
      if (next === this.readPos) this.readPos = (this.readPos + 1) & (RING_SIZE - 1);
      this.ring[this.writePos] = s;
      this.writePos = next;
    }
  }

  drainSamples(out) {
    let i = 0;
    while (i < out.length && this.readPos !== this.writePos) {
      const s = this.ring[this.readPos];
      this.lastSample = s;
      out[i++] = s;
      this.readPos = (this.readPos + 1) & (RING_SIZE - 1);
    }
    while (i < out.length) {
      this.lastSample *= 0.98;
      out[i++] = this.lastSample;
    }
  }

  async initAudio() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") await this.ctx.resume();
      return;
    }
    if (typeof window === "undefined") return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx({ sampleRate: SAMPLE_RATE });
    this.gain = this.ctx.createGain();
    this.gain.gain.value = this.muted ? 0 : this.volume;
    this.gain.connect(this.ctx.destination);

    // ScriptProcessorNode fallback (works reliably across file://, localhost, and GitHub Pages)
    const proc = this.ctx.createScriptProcessor(1024, 0, 1);
    proc.onaudioprocess = (ev) => {
      const out = ev.outputBuffer.getChannelData(0);
      this.drainSamples(out);
    };
    proc.connect(this.gain);
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.gain) this.gain.gain.value = this.muted ? 0 : this.volume;
  }

  setMuted(m) {
    this.muted = !!m;
    if (this.gain) this.gain.gain.value = this.muted ? 0 : this.volume;
  }
}
