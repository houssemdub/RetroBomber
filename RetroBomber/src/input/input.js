// Neo Geo MVS Dual-Player Input Mapper (P1, P2, Coin, Start)
// Active-low registers: REG_P1CNT ($300000), REG_P2CNT ($340000), REG_STATUS_A ($320001), REG_STATUS_B ($380000)

export const BUTTON = {
  P1_UP: "P1_UP",
  P1_DOWN: "P1_DOWN",
  P1_LEFT: "P1_LEFT",
  P1_RIGHT: "P1_RIGHT",
  P1_A: "P1_A",
  P1_B: "P1_B",
  P1_C: "P1_C",
  P1_D: "P1_D",
  P1_COIN: "P1_COIN",
  P1_START: "P1_START",
  P2_UP: "P2_UP",
  P2_DOWN: "P2_DOWN",
  P2_LEFT: "P2_LEFT",
  P2_RIGHT: "P2_RIGHT",
  P2_A: "P2_A",
  P2_B: "P2_B",
  P2_START: "P2_START",
};

const P1_BIT = {
  P1_UP: 0, P1_DOWN: 1, P1_LEFT: 2, P1_RIGHT: 3,
  P1_A: 4, P1_B: 5, P1_C: 6, P1_D: 7,
};

const P2_BIT = {
  P2_UP: 0, P2_DOWN: 1, P2_LEFT: 2, P2_RIGHT: 3,
  P2_A: 4, P2_B: 5,
};

export const PRESETS = {
  AZERTY: {
    P1_UP: ["z", "arrowup"],
    P1_DOWN: ["s", "arrowdown"],
    P1_LEFT: ["q", "arrowleft"],
    P1_RIGHT: ["d", "arrowright"],
    P1_A: ["j", " ", "c"],
    P1_B: ["k", "x"],
    P1_C: ["l"],
    P1_D: ["m"],
    P1_COIN: ["shift", "5"],
    P1_START: ["enter", "1"],
    P2_UP: ["i"],
    P2_DOWN: [";"],
    P2_LEFT: ["u"],
    P2_RIGHT: ["o"],
    P2_A: ["n"],
    P2_B: ["b"],
    P2_START: ["2"],
  },
  QWERTY: {
    P1_UP: ["w", "arrowup"],
    P1_DOWN: ["s", "arrowdown"],
    P1_LEFT: ["a", "arrowleft"],
    P1_RIGHT: ["d", "arrowright"],
    P1_A: ["j", " ", "z"],
    P1_B: ["k", "x"],
    P1_C: ["l"],
    P1_D: [";"],
    P1_COIN: ["shift", "5"],
    P1_START: ["enter", "1"],
    P2_UP: ["i"],
    P2_DOWN: ["m"],
    P2_LEFT: ["u"],
    P2_RIGHT: ["o"],
    P2_A: ["n"],
    P2_B: ["b"],
    P2_START: ["2"],
  },
};

export class Input {
  constructor() {
    this.pressed = new Set();
    this.gpPressed = new Set();
    this.layout = "AZERTY";
    this.keyMap = structuredClone(PRESETS.AZERTY);
    this._keyMapEntries = Object.entries(this.keyMap);
    this._p1Masks = Object.entries(P1_BIT).map(([btn, bit]) => [btn, ~(1 << bit) & 0xFF]);
    this._p2Masks = Object.entries(P2_BIT).map(([btn, bit]) => [btn, ~(1 << bit) & 0xFF]);
    this._onKeyDown = this._handleKeyDown.bind(this);
    this._onKeyUp = this._handleKeyUp.bind(this);
    this._onBlur = () => this.pressed.clear();
  }

  attach() {
    if (typeof window === "undefined") return;
    window.addEventListener("keydown", this._onKeyDown);
    window.addEventListener("keyup", this._onKeyUp);
    window.addEventListener("blur", this._onBlur);
  }

  detach() {
    if (typeof window === "undefined") return;
    window.removeEventListener("keydown", this._onKeyDown);
    window.removeEventListener("keyup", this._onKeyUp);
    window.removeEventListener("blur", this._onBlur);
  }

  setLayout(layout) {
    this.layout = layout === "QWERTY" ? "QWERTY" : "AZERTY";
    this.keyMap = structuredClone(PRESETS[this.layout]);
    this._keyMapEntries = Object.entries(this.keyMap);
  }

  loadKeyMap(saved, layout) {
    if (layout) this.layout = layout === "QWERTY" ? "QWERTY" : "AZERTY";
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      const base = structuredClone(PRESETS[this.layout]);
      for (const [btn, keys] of Object.entries(saved)) {
        if (Object.prototype.hasOwnProperty.call(base, btn) && Array.isArray(keys)) {
          const valid = keys.filter((k) => typeof k === "string");
          if (valid.length > 0) base[btn] = valid;
        }
      }
      this.keyMap = base;
      this._keyMapEntries = Object.entries(this.keyMap);
    }
  }

  bindKey(btn, rawKey) {
    const k = rawKey.toLowerCase();
    const cur = this.keyMap[btn] || [];
    const arrowKeep = cur.filter((x) => x.startsWith("arrow"));
    this.keyMap[btn] = arrowKeep.length && !k.startsWith("arrow") ? [k, ...arrowKeep] : [k];
    this._keyMapEntries = Object.entries(this.keyMap);
  }

  formatKey(btn) {
    const keys = this.keyMap[btn] || [];
    const primary = keys.find((k) => !k.startsWith("arrow")) || keys[0] || "?";
    if (primary === " ") return "SPACE";
    if (primary === "enter") return "ENTER";
    if (primary === "shift") return "SHIFT";
    if (primary.startsWith("arrow")) return primary.replace("arrow", "").toUpperCase();
    return primary.toUpperCase();
  }

  _matchKey(key) {
    const k = key.toLowerCase();
    const hits = [];
    for (const [btn, list] of this._keyMapEntries) {
      if (list.includes(k)) hits.push(btn);
    }
    return hits;
  }

  _handleKeyDown(e) {
    const tag = e.target && e.target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    const hits = this._matchKey(e.key);
    if (hits.length) {
      e.preventDefault();
      for (const b of hits) this.pressed.add(b);
    }
  }

  _handleKeyUp(e) {
    const hits = this._matchKey(e.key);
    for (const b of hits) this.pressed.delete(b);
  }

  pollGamepad() {
    if (typeof navigator === "undefined" || !navigator.getGamepads) return;
    this.gpPressed.clear();
    const gps = navigator.getGamepads();
    if (!gps) return;

    const gp1 = gps[0];
    if (gp1) {
      const ax0 = gp1.axes[0] || 0;
      const ax1 = gp1.axes[1] || 0;
      if (gp1.buttons[12]?.pressed || ax1 < -0.5) this.gpPressed.add(BUTTON.P1_UP);
      if (gp1.buttons[13]?.pressed || ax1 > 0.5) this.gpPressed.add(BUTTON.P1_DOWN);
      if (gp1.buttons[14]?.pressed || ax0 < -0.5) this.gpPressed.add(BUTTON.P1_LEFT);
      if (gp1.buttons[15]?.pressed || ax0 > 0.5) this.gpPressed.add(BUTTON.P1_RIGHT);
      if (gp1.buttons[0]?.pressed) this.gpPressed.add(BUTTON.P1_A);
      if (gp1.buttons[1]?.pressed || gp1.buttons[2]?.pressed) this.gpPressed.add(BUTTON.P1_B);
      if (gp1.buttons[3]?.pressed) this.gpPressed.add(BUTTON.P1_C);
      if (gp1.buttons[4]?.pressed || gp1.buttons[5]?.pressed) this.gpPressed.add(BUTTON.P1_D);
      if (gp1.buttons[8]?.pressed) this.gpPressed.add(BUTTON.P1_COIN);
      if (gp1.buttons[9]?.pressed) this.gpPressed.add(BUTTON.P1_START);
    }

    const gp2 = gps[1];
    if (gp2) {
      const ax0 = gp2.axes[0] || 0;
      const ax1 = gp2.axes[1] || 0;
      if (gp2.buttons[12]?.pressed || ax1 < -0.5) this.gpPressed.add(BUTTON.P2_UP);
      if (gp2.buttons[13]?.pressed || ax1 > 0.5) this.gpPressed.add(BUTTON.P2_DOWN);
      if (gp2.buttons[14]?.pressed || ax0 < -0.5) this.gpPressed.add(BUTTON.P2_LEFT);
      if (gp2.buttons[15]?.pressed || ax0 > 0.5) this.gpPressed.add(BUTTON.P2_RIGHT);
      if (gp2.buttons[0]?.pressed) this.gpPressed.add(BUTTON.P2_A);
      if (gp2.buttons[1]?.pressed || gp2.buttons[2]?.pressed) this.gpPressed.add(BUTTON.P2_B);
      if (gp2.buttons[9]?.pressed) this.gpPressed.add(BUTTON.P2_START);
    }
  }

  isDown(btn) {
    return this.pressed.has(btn) || this.gpPressed.has(btn);
  }

  // Scripted input helper for headless verification
  setButton(btn, down) {
    if (down) this.pressed.add(btn);
    else this.pressed.delete(btn);
  }

  readP1Cnt() {
    let v = 0xFF;
    for (let i = 0; i < this._p1Masks.length; i++) {
      const [btn, mask] = this._p1Masks[i];
      if (this.isDown(btn)) v &= mask;
    }
    return v & 0xFF;
  }

  readP2Cnt() {
    let v = 0xFF;
    for (let i = 0; i < this._p2Masks.length; i++) {
      const [btn, mask] = this._p2Masks[i];
      if (this.isDown(btn)) v &= mask;
    }
    return v & 0xFF;
  }

  readStatusA() {
    let v = 0xFF;
    if (this.isDown(BUTTON.P1_COIN)) v &= ~0x01;
    return v & 0xFF;
  }

  readStatusB() {
    // Bits 0..3: P1 Start, P1 Select, P2 Start, P2 Select (active low)
    // Bits 4..5: Memcard not inserted (1), Bit 7: 1 = MVS
    let v = 0xBF;
    if (this.isDown(BUTTON.P1_START)) v &= ~0x01;
    if (this.isDown(BUTTON.P2_START)) v &= ~0x04;
    return v & 0xFF;
  }
}
