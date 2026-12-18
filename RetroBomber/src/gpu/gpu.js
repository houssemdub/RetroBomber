// Neo Geo LSPC2-A2 GPU Renderer (320x224 native)
// Renders 384 chained sprite strips (SCB1-SCB4) + top-priority 8x8 Fix Layer (40x28 visible).

export const SCREEN_W = 320;
export const SCREEN_H = 224;

export class NeoGpu {
  constructor() {
    this.vram = new Uint16Array(0x10000); // 64K words ($0000-$FFFF)
    this.frameBuffer = new Uint32Array(SCREEN_W * SCREEN_H);
    this.sTiles = null; // Decoded S1 fix tiles: 4096 * 64 bytes (4-bit color index)
    this.cTiles = null; // Decoded C-ROM 16x16 tiles: numTiles * 256 bytes (4-bit color index)
    this.numCTiles = 0;
    this.frameCounter = 0;
    this.autoAnimTimer = 0;
    this.autoAnimSpeed = 0;
    this.shadow = false;
    this.palLut = new Uint32Array(4096);
  }

  loadRoms(sRom, cPairs) {
    // Decode S1 Fix ROM (8x8x4bpp, 32 bytes/tile)
    const numSTiles = (sRom.length / 32) | 0;
    this.sTiles = new Uint8Array(numSTiles * 64);
    const colOrder = [4, 5, 6, 7, 0, 1, 2, 3];
    for (let t = 0; t < numSTiles; t++) {
      const base = t * 32;
      const dst = t * 64;
      for (let strip = 0; strip < 4; strip++) {
        const cLeft = colOrder[strip * 2];
        const cRight = colOrder[strip * 2 + 1];
        for (let y = 0; y < 8; y++) {
          const b = sRom[base + strip * 8 + y];
          this.sTiles[dst + y * 8 + cLeft] = b & 0x0F;
          this.sTiles[dst + y * 8 + cRight] = (b >> 4) & 0x0F;
        }
      }
    }

    // Decode C-ROM pairs (16x16x4bpp, 64 bytes C1 + 64 bytes C2 per tile)
    let totalTiles = 0;
    for (const [c1] of cPairs) totalTiles += (c1.length / 64) | 0;
    this.numCTiles = totalTiles;
    this.cTiles = new Uint8Array(totalTiles * 256);

    let tileIdx = 0;
    for (const [c1, c2] of cPairs) {
      const count = (c1.length / 64) | 0;
      for (let t = 0; t < count; t++) {
        const dst = tileIdx * 256;
        const src = t * 64;
        // Right half (bytes 0..31) and Left half (bytes 32..63)
        for (let half = 0; half < 2; half++) {
          const xBase = half === 0 ? 8 : 0;
          const hOff = half * 32;
          for (let y = 0; y < 16; y++) {
            const pOff = src + hOff + y * 2;
            const bp0 = c1[pOff];
            const bp1 = c1[pOff + 1];
            const bp2 = c2[pOff];
            const bp3 = c2[pOff + 1];
            const rowDst = dst + y * 16 + xBase;
            for (let x = 0; x < 8; x++) {
              const bit = 1 << x;
              const px = ((bp0 & bit) ? 1 : 0)
                | ((bp1 & bit) ? 2 : 0)
                | ((bp2 & bit) ? 4 : 0)
                | ((bp3 & bit) ? 8 : 0);
              this.cTiles[rowDst + x] = px;
            }
          }
        }
        tileIdx++;
      }
    }
  }

  // Convert Neo Geo 16-bit palette word to ABGR32 (little-endian Uint32Array for ImageData/WebGL2)
  static decodeColor(w) {
    const dark = (w >> 15) & 1;
    const r5 = (((w >> 8) & 0xF) << 1) | ((w >> 14) & 1);
    const g5 = (((w >> 4) & 0xF) << 1) | ((w >> 13) & 1);
    const b5 = ((w & 0xF) << 1) | ((w >> 12) & 1);
    const r6 = (r5 << 1) | (dark ^ 1);
    const g6 = (g5 << 1) | (dark ^ 1);
    const b6 = (b5 << 1) | (dark ^ 1);
    const r = (r6 << 2) | (r6 >> 4);
    const g = (g6 << 2) | (g6 >> 4);
    const b = (b6 << 2) | (b6 >> 4);
    return (0xFF << 24) | (b << 16) | (g << 8) | r;
  }

  buildPaletteLut(palRam, palBankOffset) {
    const lut = this.palLut;
    for (let i = 0; i < 4096; i++) {
      const off = palBankOffset + i * 2;
      const w = (palRam[off] << 8) | palRam[off + 1];
      lut[i] = NeoGpu.decodeColor(w);
    }
    return lut;
  }

  renderFrame(palRam, palBank = 0) {
    const fb = this.frameBuffer;
    const palLut = this.buildPaletteLut(palRam, palBank * 0x2000);
    const backdrop = palLut[0xFFF]; // $401FFE
    fb.fill(backdrop);

    if (this.cTiles && this.numCTiles > 0) {
      this._renderSprites(fb, palLut);
    }
    if (this.sTiles) {
      this._renderFixLayer(fb, palLut);
    }

    this.frameCounter++;
    if (this.autoAnimSpeed > 0 && (this.frameCounter % (this.autoAnimSpeed + 1)) === 0) {
      this.autoAnimTimer = (this.autoAnimTimer + 1) & 7;
    } else if (this.autoAnimSpeed === 0) {
      this.autoAnimTimer = (this.autoAnimTimer + 1) & 7;
    }
  }

  _renderSprites(fb, palLut) {
    const vram = this.vram;
    const cTiles = this.cTiles;
    const numCTiles = this.numCTiles;
    const animTimer = this.autoAnimTimer;

    let prevX = 0;
    let prevY = 0;
    let prevW = 16;
    let prevH = 0;

    for (let spr = 0; spr < 384; spr++) {
      const scb2 = vram[0x8000 + spr];
      const scb3 = vram[0x8200 + spr];
      const scb4 = vram[0x8400 + spr];

      const sticky = (scb3 & 0x0040) !== 0;
      let hTiles = scb3 & 0x003F;
      const hShrink = (scb2 >> 8) & 0x0F;
      const vShrink = scb2 & 0xFF;

      let x, y;
      if (sticky) {
        x = (prevX + prevW) & 0x1FF;
        y = prevY;
        hTiles = prevH;
      } else {
        x = (scb4 >> 7) & 0x1FF;
        y = (496 - ((scb3 >> 7) & 0x1FF)) & 0x1FF;
      }

      const w = hShrink + 1;
      prevX = x;
      prevY = y;
      prevW = w;
      prevH = hTiles;

      if (hTiles === 0) continue;
      if (hTiles > 32) hTiles = 32;

      // Wrap X into [-16, 320)
      let sx = x;
      if (sx >= 0x1E0) sx -= 0x200;
      if (sx + w <= 0 || sx >= SCREEN_W) continue;

      const scb1Base = spr * 64;
      const tileH = vShrink === 0xFF ? 16 : Math.max(1, ((vShrink + 1) * 16) >> 8);

      for (let t = 0; t < hTiles; t++) {
        let ty = (y + t * tileH) & 0x1FF;
        if (ty >= 0x1E0) ty -= 0x200;
        if (ty + tileH <= 0 || ty >= SCREEN_H) continue;

        const w0 = vram[scb1Base + t * 2];
        const w1 = vram[scb1Base + t * 2 + 1];
        let tile = w0 | ((w1 & 0x00F0) << 12);
        const autoAnim = (w1 >> 2) & 3;
        if (autoAnim === 1) tile = (tile & ~3) | (animTimer & 3);
        else if (autoAnim === 2 || autoAnim === 3) tile = (tile & ~7) | (animTimer & 7);

        if (tile >= numCTiles) tile %= numCTiles;
        const palBase = ((w1 >> 8) & 0xFF) << 4;
        const hFlip = (w1 & 1) !== 0;
        const vFlip = (w1 & 2) !== 0;
        const tileOff = tile * 256;

        for (let py = 0; py < tileH; py++) {
          const dy = ty + py;
          if (dy < 0 || dy >= SCREEN_H) continue;
          let srcY = ((py * 16) / tileH) | 0;
          if (vFlip) srcY = 15 - srcY;
          const rowOff = tileOff + srcY * 16;
          const fbRow = dy * SCREEN_W;

          for (let px = 0; px < w; px++) {
            const dx = sx + px;
            if (dx < 0 || dx >= SCREEN_W) continue;
            let srcX = ((px * 16) / w) | 0;
            if (hFlip) srcX = 15 - srcX;
            const c = cTiles[rowOff + srcX];
            if (c !== 0) {
              fb[fbRow + dx] = palLut[palBase + c];
            }
          }
        }
      }
    }
  }

  _renderFixLayer(fb, palLut) {
    const vram = this.vram;
    const sTiles = this.sTiles;
    const maxTiles = (sTiles.length / 64) | 0;

    for (let col = 0; col < 40; col++) {
      const colBase = 0x7000 + col * 32;
      const sx = col * 8;
      for (let row = 2; row < 30; row++) {
        const w = vram[colBase + row];
        let tile = w & 0x0FFF;
        if (tile === 0x020 || tile >= maxTiles) {
          // Still check if tile 0x20 is blank; fast skip only if out of range
          if (tile >= maxTiles) continue;
        }
        const palBase = ((w >> 12) & 0x0F) << 4;
        const tileOff = tile * 64;
        const sy = (row - 2) * 8;

        for (let y = 0; y < 8; y++) {
          const fbRow = (sy + y) * SCREEN_W + sx;
          const tRow = tileOff + y * 8;
          for (let x = 0; x < 8; x++) {
            const c = sTiles[tRow + x];
            if (c !== 0) {
              fb[fbRow + x] = palLut[palBase + c];
            }
          }
        }
      }
    }
  }
}

export class ScreenPresenter {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = null;
    this.ctx2d = null;
    this.imgData = null;
    this.imgU32 = null;
    this.tex = null;
    this.uEnhancedLoc = null;
    this.enhanced = true;

    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false });
    if (gl) {
      this._initWebGL2(gl);
    } else {
      this.ctx2d = canvas.getContext("2d", { alpha: false });
      this.imgData = this.ctx2d.createImageData(SCREEN_W, SCREEN_H);
      this.imgU32 = new Uint32Array(this.imgData.data.buffer);
    }
  }

  setEnhanced(on) {
    this.enhanced = !!on;
  }

  _initWebGL2(gl) {
    this.canvas.width = SCREEN_W * 4;
    this.canvas.height = SCREEN_H * 4;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);

    const vsSrc = `#version 300 es
      out vec2 vUv;
      void main() {
        vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
        vUv = vec2((pos.x + 1.0) * 0.5, 1.0 - (pos.y + 1.0) * 0.5);
        gl_Position = vec4(pos, 0.0, 1.0);
      }`;
    const fsSrc = `#version 300 es
      precision highp float;
      in vec2 vUv;
      uniform sampler2D uTex;
      uniform int uEnhanced;
      out vec4 fragColor;

      float cdist(vec3 a, vec3 b) {
        vec3 d = a - b;
        float y = dot(d, vec3(0.299, 0.587, 0.114));
        return abs(y) * 2.0 + dot(abs(d), vec3(0.5, 0.5, 0.5));
      }

      vec3 fetch(ivec2 p) {
        return texelFetch(uTex, clamp(p, ivec2(0), ivec2(${SCREEN_W - 1}, ${SCREEN_H - 1})), 0).rgb;
      }

      void main() {
        vec2 texSize = vec2(${SCREEN_W}.0, ${SCREEN_H}.0);
        vec2 p = vUv * texSize;
        ivec2 ip = ivec2(floor(p));
        vec3 E = fetch(ip);

        if (uEnhanced == 0) {
          fragColor = vec4(E, 1.0);
          return;
        }

        vec2 f = fract(p) - 0.5;
        vec3 B = fetch(ip + ivec2(0, -1));
        vec3 D = fetch(ip + ivec2(-1, 0));
        vec3 F = fetch(ip + ivec2(1, 0));
        vec3 H = fetch(ip + ivec2(0, 1));

        // 4x edge-aware diagonal anti-aliasing (EPX/xBR-inspired)
        float sx = f.x < 0.0 ? -1.0 : 1.0;
        float sy = f.y < 0.0 ? -1.0 : 1.0;
        vec3 hNbr = f.x < 0.0 ? D : F;
        vec3 vNbr = f.y < 0.0 ? B : H;
        vec3 diag = fetch(ip + ivec2(int(sx), int(sy)));
        vec3 hOpp = f.x < 0.0 ? F : D;
        vec3 vOpp = f.y < 0.0 ? H : B;

        const float TH = 0.14;
        vec3 col = E;
        bool hvSame = cdist(hNbr, vNbr) < TH;
        bool diffE = cdist(hNbr, E) > TH && cdist(vNbr, E) > TH;
        bool notFlat = cdist(hNbr, vOpp) > TH || cdist(vNbr, hOpp) > TH;
        bool notDiag = cdist(E, diag) > TH || cdist(hNbr, vNbr) < cdist(E, diag);

        if (hvSame && diffE && notFlat && notDiag) {
          // Distance from the 45-degree corner bevel line |fx| + |fy| = 0.5
          float d = abs(f.x) + abs(f.y) - 0.5;
          float w = smoothstep(-0.18, 0.18, d);
          col = mix(E, 0.5 * (hNbr + vNbr), w);
        }

        // Subtle vibrancy & crispness boost
        float luma = dot(col, vec3(0.299, 0.587, 0.114));
        col = clamp(mix(vec3(luma), col, 1.06), 0.0, 1.0);
        fragColor = vec4(col, 1.0);
      }`;
    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        console.error("Shader compile error:", gl.getShaderInfoLog(s));
      }
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    this.uEnhancedLoc = gl.getUniformLocation(prog, "uEnhanced");

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, SCREEN_W, SCREEN_H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

    this.gl = gl;
    this.tex = tex;
  }

  present(frameBufferU32) {
    if (this.gl) {
      const gl = this.gl;
      gl.uniform1i(this.uEnhancedLoc, this.enhanced ? 1 : 0);
      gl.bindTexture(gl.TEXTURE_2D, this.tex);
      gl.texSubImage2D(
        gl.TEXTURE_2D, 0, 0, 0, SCREEN_W, SCREEN_H,
        gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(frameBufferU32.buffer)
      );
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    } else if (this.ctx2d) {
      this.imgU32.set(frameBufferU32);
      this.ctx2d.putImageData(this.imgData, 0, 0);
    }
  }

  clear() {
    if (this.gl) {
      this.gl.clearColor(0.008, 0.012, 0.024, 1);
      this.gl.clear(this.gl.COLOR_BUFFER_BIT);
    } else if (this.ctx2d) {
      this.ctx2d.fillStyle = "#020306";
      this.ctx2d.fillRect(0, 0, SCREEN_W, SCREEN_H);
    }
  }
}
