// RetroBomber Main Entry Point — 60 Hz Arcade Loop, ZIP Boot/Cache, Save States, Leaderboard & Cabinet UI
import { OpenNeoBios } from "./bios/open_bios.js";
import { parseZipEntries, extractNeoBombeRomSet, decodeBase64 } from "./rom/zip_loader.js";
import { NeoGpu, ScreenPresenter } from "./gpu/gpu.js";
import { NeoApu } from "./audio/apu.js";
import { Input, BUTTON } from "./input/input.js";
import { M68kCpu } from "./cpu/cpu.js";
import { attachLifter } from "./cpu/lifter.js";
import { applyRebrand } from "./rebrand/rebrand.js";
import { Cheats } from "./cheats/cheats.js";
import {
  cacheRom, loadCachedRom, clearCachedRom,
  getPlayerName, setPlayerName,
  loadKeybindings, saveKeybindings,
  loadSram, saveSram,
  recordScore, fetchGlobalScores,
} from "./storage/storage.js";

const FRAME_MS = 1000 / 60.0;
const KEY_LABELS = [
  [BUTTON.P1_UP, "P1 UP"],
  [BUTTON.P1_DOWN, "P1 DOWN"],
  [BUTTON.P1_LEFT, "P1 LEFT"],
  [BUTTON.P1_RIGHT, "P1 RIGHT"],
  [BUTTON.P1_A, "P1 BOMB (A)"],
  [BUTTON.P1_B, "P1 SPECIAL (B)"],
  [BUTTON.P1_COIN, "COIN"],
  [BUTTON.P1_START, "P1 START"],
  [BUTTON.P2_UP, "P2 UP"],
  [BUTTON.P2_DOWN, "P2 DOWN"],
  [BUTTON.P2_LEFT, "P2 LEFT"],
  [BUTTON.P2_RIGHT, "P2 RIGHT"],
  [BUTTON.P2_A, "P2 BOMB (A)"],
  [BUTTON.P2_START, "P2 START"],
];

const canvas = document.getElementById("screen");
const presenter = new ScreenPresenter(canvas);
const screenWrap = document.getElementById("screen-wrap");
const romDrop = document.getElementById("rom-drop");
const romBadge = document.getElementById("rom-badge");
const fpsEl = document.getElementById("fps");
const toastEl = document.getElementById("toast");

const bios = new OpenNeoBios();
const gpu = new NeoGpu();
const apu = new NeoApu();
const input = new Input();
const cheats = new Cheats();

const savedKeys = loadKeybindings();
input.loadKeyMap(savedKeys.keyMap, savedKeys.layout);
input.attach();

let cpu = null;
let paused = false;
let running = false;
let sessionCheated = false;
let lastRecordedScore = 0;
let saveSlot = null;
let playerName = getPlayerName() || "";
let listeningBtn = null;
let intScale = 0; // 0 = FIT, 2 = 2X, 3 = 3X

let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 1600);
}

function setCartStatus(ready) {
  romBadge.textContent = ready ? "CART READY" : "NO CART";
  romBadge.classList.toggle("ready", ready);
  romDrop.classList.toggle("open", !ready);
}

function pad2(n) { return String(n).padStart(2, "0"); }
function formatScoreDate(iso) {
  if (!iso) return "----/--/-- --:--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "----/--/-- --:--";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function renderScoreboard(scores, online = null) {
  const list = document.getElementById("scoreboard");
  const net = document.getElementById("net-status");
  if (online !== null) {
    net.textContent = online ? "GLOBAL" : "LOCAL";
    net.classList.toggle("online", online);
  }
  list.innerHTML = "";
  if (!scores || !scores.length) {
    const li = document.createElement("li");
    li.innerHTML = `<span class="score-rank">-</span><span class="score-name">NO SCORES YET</span><span class="score-val">0</span>`;
    list.appendChild(li);
    return;
  }
  scores.forEach((s, i) => {
    const li = document.createElement("li");
    if (playerName && s.name === playerName) li.classList.add("me");
    const stg = s.stage || 1;
    const dt = formatScoreDate(s.updated_at);
    li.innerHTML = `
      <span class="score-rank">#${i + 1}</span>
      <span class="score-name">${s.name}</span>
      <span class="score-val">${String(s.score).padStart(6, "0")}</span>
      <div class="score-meta"><span>STG ${stg}</span><span>${dt}</span></div>
    `;
    list.appendChild(li);
  });
}

async function refreshGlobalLeaderboard() {
  const { scores, online } = await fetchGlobalScores();
  renderScoreboard(scores, online);
}

function syncScoreLabel() {
  const lbl = document.getElementById("hud-score-label");
  lbl.textContent = sessionCheated ? "SCORE [CHEAT]" : "SCORE";
  lbl.classList.toggle("unranked", sessionCheated);
}

function updateCheatButtons() {
  const map = [
    ["cheat-god", cheats.godMode],
    ["cheat-lives", cheats.infiniteLives],
    ["cheat-fire", cheats.maxFirepower],
    ["cheat-remote", cheats.remoteDetonator],
  ];
  for (const [id, on] of map) {
    const el = document.getElementById(id);
    el.classList.toggle("on", on);
    el.querySelector(".cheat-state").textContent = on ? "ON" : "OFF";
  }
  syncScoreLabel();
}

function renderKeyList() {
  const layoutBtn = document.getElementById("btn-layout");
  layoutBtn.textContent = input.layout;
  const list = document.getElementById("key-list");
  list.innerHTML = "";
  for (const [btn, label] of KEY_LABELS) {
    const row = document.createElement("button");
    row.className = "key-row" + (listeningBtn === btn ? " listening" : "");
    row.innerHTML = `<span>${label}</span><span class="key-badge">${listeningBtn === btn ? "PRESS KEY" : input.formatKey(btn)}</span>`;
    row.onclick = () => {
      listeningBtn = listeningBtn === btn ? null : btn;
      renderKeyList();
    };
    list.appendChild(row);
  }
}

window.addEventListener("pointerdown", () => apu.initAudio(), { once: true });
window.addEventListener("keydown", (e) => {
  apu.initAudio();
  if (listeningBtn) {
    e.preventDefault();
    e.stopPropagation();
    if (e.key !== "Escape") {
      input.bindKey(listeningBtn, e.key);
      saveKeybindings(input.keyMap, input.layout);
    }
    listeningBtn = null;
    renderKeyList();
    return;
  }
  if (e.key === "F5") { e.preventDefault(); quickSave(); }
  else if (e.key === "F8") { e.preventDefault(); quickLoad(); }
  else if (e.key.toLowerCase() === "p" && document.activeElement?.tagName !== "INPUT") {
    togglePause();
  }
}, true);

async function bootZipBytes(zipBytes, persist = true) {
  const entries = await parseZipEntries(zipBytes);
  const rom = extractNeoBombeRomSet(entries);
  applyRebrand(rom.pRom);
  gpu.loadRoms(rom.sRom, rom.cPairs);
  apu.loadRoms(rom.mRom, rom.vRom);

  const sram = loadSram();
  bios.initSramDefaults(sram);

  cpu = new M68kCpu({ romP: rom.pRom, bios: bios.getBytes(), gpu, apu, input, sram });
  attachLifter(cpu);
  cheats.attachCpu(cpu);
  cpu.onBeforeFrame = (c) => cheats.apply(c);
  cpu.reset();

  if (persist) await cacheRom(zipBytes);
  sessionCheated = cheats.isAnyOn();
  lastRecordedScore = 0;
  paused = false;
  running = true;
  document.getElementById("btn-pause").textContent = "Pause";
  setCartStatus(true);
  syncScoreLabel();
  showToast("CARTRIDGE LOADED");
}

function quickSave() {
  if (!cpu) return;
  saveSlot = {
    d: new Int32Array(cpu.d),
    a: new Int32Array(cpu.a),
    usp: cpu.usp, ssp: cpu.ssp, pc: cpu.pc, sr: cpu.sr,
    biosMapped: cpu.biosMapped, brdFix: cpu.brdFix, palBank: cpu.palBank,
    sramLocked: cpu.sramLocked, vramAddr: cpu.vramAddr, vramMod: cpu.vramMod,
    ram: new Uint8Array(cpu.ram),
    palRam: new Uint8Array(cpu.palRam),
    sram: new Uint8Array(cpu.sram),
    vram: new Uint16Array(gpu.vram),
    sessionCheated,
  };
  showToast("STATE SAVED (F5)");
}

function quickLoad() {
  if (!cpu || !saveSlot) return;
  cpu.d.set(saveSlot.d);
  cpu.a.set(saveSlot.a);
  cpu.usp = saveSlot.usp; cpu.ssp = saveSlot.ssp; cpu.pc = saveSlot.pc; cpu.sr = saveSlot.sr;
  cpu.biosMapped = saveSlot.biosMapped; cpu.brdFix = saveSlot.brdFix;
  cpu.palBank = saveSlot.palBank; cpu.sramLocked = saveSlot.sramLocked;
  cpu.vramAddr = saveSlot.vramAddr; cpu.vramMod = saveSlot.vramMod;
  cpu.ram.set(saveSlot.ram);
  cpu.palRam.set(saveSlot.palRam);
  cpu.sram.set(saveSlot.sram);
  gpu.vram.set(saveSlot.vram);
  sessionCheated = saveSlot.sessionCheated || cheats.isAnyOn();
  syncScoreLabel();
  showToast("STATE LOADED (F8)");
}

function togglePause() {
  if (!cpu) return;
  paused = !paused;
  document.getElementById("btn-pause").textContent = paused ? "Resume" : "Pause";
  showToast(paused ? "PAUSED" : "RESUMED");
}

function resetGame() {
  if (!cpu) return;
  cpu.reset();
  apu.reset();
  sessionCheated = cheats.isAnyOn();
  lastRecordedScore = 0;
  paused = false;
  document.getElementById("btn-pause").textContent = "Pause";
  syncScoreLabel();
  showToast("SYSTEM RESET");
}

function updateHudNow() {
  if (!cpu) return;
  const hud = cheats.readHud(cpu);
  document.getElementById("hud-score").textContent = String(hud.score).padStart(6, "0");
  document.getElementById("hud-lives").textContent = hud.inGame ? String(hud.lives) : "--";
  document.getElementById("hud-stage").textContent = hud.inGame ? String(hud.stage) : "--";
  if (!hud.inGame && !cheats.isAnyOn()) {
    sessionCheated = false;
    lastRecordedScore = 0;
    syncScoreLabel();
  }
  if (hud.inGame && !sessionCheated && hud.score > lastRecordedScore && playerName) {
    lastRecordedScore = hud.score;
    recordScore(playerName, hud.score, hud.stage, false, (scores, online) => renderScoreboard(scores, online));
  }
}

// Player Name Gate
const nameModal = document.getElementById("name-modal");
const nameInput = document.getElementById("name-input");
function applyPlayerName(raw) {
  playerName = (raw || "BOMBER1").trim().slice(0, 12).toUpperCase() || "BOMBER1";
  setPlayerName(playerName);
  document.getElementById("hud-name").textContent = playerName;
  nameModal.classList.remove("open");
  apu.initAudio();
}
document.getElementById("box-player").onclick = () => {
  nameInput.value = playerName;
  nameModal.classList.add("open");
  nameInput.focus();
};
document.getElementById("btn-name-ok").onclick = () => applyPlayerName(nameInput.value);
nameInput.addEventListener("keydown", (e) => { if (e.key === "Enter") applyPlayerName(nameInput.value); });
if (!playerName) {
  nameModal.classList.add("open");
} else {
  document.getElementById("hud-name").textContent = playerName;
}

// Toolbar & Drop Handlers
const fileEl = document.getElementById("rom-file");
async function handleZipFile(file) {
  if (!file) return;
  try {
    await apu.initAudio();
    const buf = new Uint8Array(await file.arrayBuffer());
    await bootZipBytes(buf, true);
  } catch (err) {
    showToast("ERR: " + err.message);
  }
}
document.getElementById("btn-drop-select").onclick = () => { fileEl.value = ""; fileEl.click(); };
document.getElementById("btn-insert-rom").onclick = () => { fileEl.value = ""; fileEl.click(); };
fileEl.onchange = (e) => handleZipFile(e.target.files?.[0]);

window.addEventListener("dragover", (e) => { e.preventDefault(); });
window.addEventListener("drop", (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files?.[0];
  if (f) handleZipFile(f);
});

document.getElementById("btn-pause").onclick = togglePause;
document.getElementById("btn-reset").onclick = resetGame;
document.getElementById("btn-save").onclick = quickSave;
document.getElementById("btn-load").onclick = quickLoad;
document.getElementById("btn-scanlines").onclick = (e) => {
  const on = screenWrap.classList.toggle("crt");
  e.currentTarget.textContent = on ? "CRT: ON" : "CRT: OFF";
  e.currentTarget.classList.toggle("active", on);
};
document.getElementById("btn-scale").onclick = (e) => {
  intScale = intScale === 0 ? 2 : (intScale === 2 ? 3 : 0);
  if (intScale === 0) {
    screenWrap.style.width = "";
    e.currentTarget.textContent = "Scale: FIT";
  } else {
    screenWrap.style.width = `${320 * intScale}px`;
    e.currentTarget.textContent = `Scale: ${intScale}X`;
  }
};
document.getElementById("btn-fullscreen").onclick = () => {
  const cab = document.getElementById("cabinet");
  if (document.fullscreenElement) document.exitFullscreen();
  else cab.requestFullscreen?.();
};
document.getElementById("btn-mute").onclick = (e) => {
  apu.setMuted(!apu.muted);
  e.currentTarget.textContent = apu.muted ? "Unmute" : "Mute";
  e.currentTarget.classList.toggle("active", apu.muted);
};
document.getElementById("vol-slider").oninput = (e) => apu.setVolume(parseFloat(e.target.value));
document.getElementById("btn-clear-cache").onclick = async () => {
  await clearCachedRom();
  cpu = null;
  running = false;
  setCartStatus(false);
  presenter.clear();
  showToast("CARTRIDGE EJECTED");
};
document.getElementById("btn-refresh-scores").onclick = refreshGlobalLeaderboard;

// Cheats
function toggleCheat(prop) {
  cheats[prop] = !cheats[prop];
  if (cheats[prop]) sessionCheated = true;
  updateCheatButtons();
}
document.getElementById("cheat-god").onclick = () => toggleCheat("godMode");
document.getElementById("cheat-lives").onclick = () => toggleCheat("infiniteLives");
document.getElementById("cheat-fire").onclick = () => toggleCheat("maxFirepower");
document.getElementById("cheat-remote").onclick = () => toggleCheat("remoteDetonator");
document.getElementById("cheat-skip").onclick = () => {
  if (!cpu) return;
  if (cheats.triggerStageClear(cpu)) {
    sessionCheated = true;
    syncScoreLabel();
    showToast("STAGE ADVANCED");
  }
};

document.getElementById("btn-layout").onclick = () => {
  input.setLayout(input.layout === "AZERTY" ? "QWERTY" : "AZERTY");
  saveKeybindings(input.keyMap, input.layout);
  renderKeyList();
};

// Main 60 Hz Loop
let lastTime = performance.now();
let accum = 0;
let fpsFrames = 0;
let fpsLast = performance.now();
let sramTick = 0;

function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min(now - lastTime, FRAME_MS * 3);
  lastTime = now;

  if (running && cpu && !paused) {
    accum += dt;
    let stepped = false;
    while (accum >= FRAME_MS) {
      input.pollGamepad();
      cpu.stepFrame();
      accum -= FRAME_MS;
      stepped = true;
      fpsFrames++;
      if (++sramTick >= 180) {
        sramTick = 0;
        saveSram(cpu.sram);
      }
    }
    if (stepped) {
      presenter.present(gpu.frameBuffer);
      updateHudNow();
    }
  }
  if (now - fpsLast >= 1000) {
    fpsEl.textContent = `${fpsFrames} FPS`;
    fpsFrames = 0;
    fpsLast = now;
  }
}

async function initBoot() {
  renderKeyList();
  updateCheatButtons();
  refreshGlobalLeaderboard();
  window.addEventListener("online", () => {
    refreshGlobalLeaderboard();
    showToast("ONLINE — SCORES SYNCED");
  });
  setInterval(() => {
    if (document.visibilityState !== "hidden") refreshGlobalLeaderboard();
  }, 15000);

  // Check embedded ZIP (standalone dist build) or IndexedDB cached ZIP
  if (typeof EMBEDDED_ZIP_B64 !== "undefined" && EMBEDDED_ZIP_B64) {
    await bootZipBytes(decodeBase64(EMBEDDED_ZIP_B64), false);
  } else {
    const cached = await loadCachedRom();
    if (cached && cached.length > 1024) {
      try {
        await bootZipBytes(cached, false);
      } catch {
        setCartStatus(false);
      }
    } else {
      setCartStatus(false);
    }
  }
  requestAnimationFrame(loop);
}

initBoot();
