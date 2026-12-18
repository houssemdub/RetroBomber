// RetroBomber Main Entry Point — 60 Hz Arcade Loop, ZIP Boot/Cache, Save States, Leaderboard & Cabinet UI
import { OpenNeoBios } from "./bios/open_bios.js";
import { parseZipEntries, extractNeoBombeRomSet, extractNeoGeoBiosFromZip, decodeBase64 } from "./rom/zip_loader.js";
import { NeoGpu, ScreenPresenter } from "./gpu/gpu.js";
import { NeoApu } from "./audio/apu.js";
import { Input, BUTTON } from "./input/input.js";
import { M68kCpu } from "./cpu/cpu.js";
import { attachLifter } from "./cpu/lifter.js";
import { applyRebrand } from "./rebrand/rebrand.js";
import { Cheats } from "./cheats/cheats.js";
import {
  cacheRom, loadCachedRom, clearCachedRom,
  cacheBiosZip, loadCachedBiosZip, clearCachedBiosZip,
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
const hudScoreEl = document.getElementById("hud-score");
const hudLivesEl = document.getElementById("hud-lives");
const hudStageEl = document.getElementById("hud-stage");
const hudScoreLabelEl = document.getElementById("hud-score-label");
const hudNameEl = document.getElementById("hud-name");
const btnPauseEl = document.getElementById("btn-pause");
const btnFullscreenEl = document.getElementById("btn-fullscreen");
const btnMuteEl = document.getElementById("btn-mute");
const volSliderEl = document.getElementById("vol-slider");
const scoreboardEl = document.getElementById("scoreboard");
const netStatusEl = document.getElementById("net-status");
const btnLayoutEl = document.getElementById("btn-layout");
const keyListEl = document.getElementById("key-list");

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
let rafId = 0;
let lastHudScore = "";
let lastHudLives = "";
let lastHudStage = "";
let lastSramSnapshot = null;
let playerName = getPlayerName() || "";
let biosMode = localStorage.getItem("rb_bios_mode") === "neogeo" ? "neogeo" : "open";
let dumpedBios = null;
let lastCartZipBytes = null;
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
  if (online !== null) {
    netStatusEl.textContent = online ? "GLOBAL" : "LOCAL";
    netStatusEl.classList.toggle("online", online);
  }
  scoreboardEl.textContent = "";
  if (!scores || !scores.length) {
    const li = document.createElement("li");
    const rankSpan = document.createElement("span");
    rankSpan.className = "score-rank";
    rankSpan.textContent = "-";
    const nameSpan = document.createElement("span");
    nameSpan.className = "score-name";
    nameSpan.textContent = "NO SCORES YET";
    const valSpan = document.createElement("span");
    valSpan.className = "score-val";
    valSpan.textContent = "0";
    li.append(rankSpan, nameSpan, valSpan);
    scoreboardEl.appendChild(li);
    return;
  }
  scores.forEach((s, i) => {
    const li = document.createElement("li");
    if (playerName && s.name === playerName) li.classList.add("me");
    const rankSpan = document.createElement("span");
    rankSpan.className = "score-rank";
    rankSpan.textContent = `#${i + 1}`;
    const nameSpan = document.createElement("span");
    nameSpan.className = "score-name";
    nameSpan.textContent = String(s.name ?? "");
    const valSpan = document.createElement("span");
    valSpan.className = "score-val";
    valSpan.textContent = String(s.score).padStart(6, "0");
    const metaDiv = document.createElement("div");
    metaDiv.className = "score-meta";
    const stgSpan = document.createElement("span");
    stgSpan.textContent = `STG ${s.stage || 1}`;
    const dtSpan = document.createElement("span");
    dtSpan.textContent = formatScoreDate(s.updated_at);
    metaDiv.append(stgSpan, dtSpan);
    li.append(rankSpan, nameSpan, valSpan, metaDiv);
    scoreboardEl.appendChild(li);
  });
}

async function refreshGlobalLeaderboard() {
  const { scores, online } = await fetchGlobalScores();
  renderScoreboard(scores, online);
}

function syncScoreLabel() {
  hudScoreLabelEl.textContent = sessionCheated ? "SCORE [CHEAT]" : "SCORE";
  hudScoreLabelEl.classList.toggle("unranked", sessionCheated);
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
  btnLayoutEl.textContent = input.layout;
  keyListEl.textContent = "";
  for (const [btn, label] of KEY_LABELS) {
    const row = document.createElement("button");
    row.className = "key-row" + (listeningBtn === btn ? " listening" : "");
    const labelSpan = document.createElement("span");
    labelSpan.textContent = label;
    const badgeSpan = document.createElement("span");
    badgeSpan.className = "key-badge";
    badgeSpan.textContent = listeningBtn === btn ? "PRESS KEY" : input.formatKey(btn);
    row.append(labelSpan, badgeSpan);
    row.onclick = () => {
      listeningBtn = listeningBtn === btn ? null : btn;
      renderKeyList();
    };
    keyListEl.appendChild(row);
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
  if (e.key === "F5" && running) { e.preventDefault(); quickSave(); }
  else if (e.key === "F8" && running) { e.preventDefault(); quickLoad(); }
  else if (e.key.toLowerCase() === "p" && document.activeElement?.tagName !== "INPUT") {
    togglePause();
  }
}, true);

async function loadDumpedBiosFromBytes(zipBytes, persist = true) {
  const entries = await parseZipEntries(zipBytes, null);
  const extracted = extractNeoGeoBiosFromZip(entries);
  dumpedBios = extracted;
  if (persist) await cacheBiosZip(zipBytes);
  return extracted;
}

async function ensureDumpedBios() {
  if (dumpedBios) return dumpedBios;
  const cached = await loadCachedBiosZip();
  if (cached && cached.length > 1024) {
    try {
      return await loadDumpedBiosFromBytes(cached, false);
    } catch {
      await clearCachedBiosZip();
    }
  }
  if (typeof EMBEDDED_BIOS_ZIP_B64 !== "undefined" && EMBEDDED_BIOS_ZIP_B64) {
    return await loadDumpedBiosFromBytes(decodeBase64(EMBEDDED_BIOS_ZIP_B64), false);
  }
  return null;
}

async function bootZipBytes(zipBytes, persist = true) {
  lastCartZipBytes = zipBytes;
  const entries = await parseZipEntries(zipBytes);
  const rom = extractNeoBombeRomSet(entries);
  applyRebrand(rom.pRom);
  gpu.loadRoms(rom.sRom, rom.cPairs);
  apu.loadRoms(rom.mRom, rom.vRom);

  const sram = loadSram();
  let activeBiosBytes = bios.getBytes();
  let activeBiosLabel = "OPEN BIOS";
  if (biosMode === "neogeo") {
    const db = await ensureDumpedBios();
    if (db) {
      activeBiosBytes = db.bytes;
      activeBiosLabel = db.name.toUpperCase();
    } else {
      biosMode = "open";
      localStorage.setItem("rb_bios_mode", "open");
      syncBiosButton();
    }
  }
  if (biosMode === "open") bios.initSramDefaults(sram);

  cpu = new M68kCpu({ romP: rom.pRom, bios: activeBiosBytes, gpu, apu, input, sram });
  attachLifter(cpu);
  cheats.attachCpu(cpu);
  cpu.onBeforeFrame = (c) => cheats.apply(c);
  cpu.reset();

  if (persist) await cacheRom(zipBytes);
  sessionCheated = cheats.isAnyOn();
  lastRecordedScore = 0;
  lastSramSnapshot = new Uint8Array(sram);
  paused = false;
  running = true;
  btnPauseEl.textContent = "Pause";
  setCartStatus(true);
  syncScoreLabel();
  showToast(`CARTRIDGE LOADED (${activeBiosLabel})`);
  scheduleLoop();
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
  lastRecordedScore = 0;
  syncScoreLabel();
  showToast("STATE LOADED (F8)");
}

function togglePause() {
  if (!cpu) return;
  paused = !paused;
  btnPauseEl.textContent = paused ? "Resume" : "Pause";
  showToast(paused ? "PAUSED" : "RESUMED");
  if (!paused) {
    lastTime = performance.now();
    scheduleLoop();
  }
}

function resetGame() {
  if (!cpu) return;
  cpu.reset();
  apu.reset();
  sessionCheated = cheats.isAnyOn();
  lastRecordedScore = 0;
  paused = false;
  btnPauseEl.textContent = "Pause";
  syncScoreLabel();
  showToast("SYSTEM RESET");
  scheduleLoop();
}

function updateHudNow() {
  if (!cpu) return;
  const hud = cheats.readHud(cpu);
  const scoreStr = String(hud.score).padStart(6, "0");
  const livesStr = hud.inGame ? String(hud.lives) : "--";
  const stageStr = hud.inGame ? (hud.stageLabel || String(hud.stage)) : "--";
  if (scoreStr !== lastHudScore) {
    hudScoreEl.textContent = scoreStr;
    lastHudScore = scoreStr;
  }
  if (livesStr !== lastHudLives) {
    hudLivesEl.textContent = livesStr;
    lastHudLives = livesStr;
  }
  if (stageStr !== lastHudStage) {
    hudStageEl.textContent = stageStr;
    lastHudStage = stageStr;
  }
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
  lastRecordedScore = 0;
  hudNameEl.textContent = playerName;
  nameModal.classList.remove("open");
  apu.initAudio();
}
const boxPlayerEl = document.getElementById("box-player");
const openNameModal = () => {
  nameInput.value = playerName;
  nameModal.classList.add("open");
  nameInput.focus();
};
boxPlayerEl.onclick = openNameModal;
boxPlayerEl.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    openNameModal();
  }
});
document.getElementById("btn-name-ok").onclick = () => applyPlayerName(nameInput.value);
nameInput.addEventListener("keydown", (e) => { if (e.key === "Enter") applyPlayerName(nameInput.value); });
if (!playerName) {
  nameModal.classList.add("open");
} else {
  hudNameEl.textContent = playerName;
}

// Toolbar & Drop Handlers
const fileEl = document.getElementById("rom-file");
async function handleZipFile(file) {
  if (!file) return;
  try {
    await apu.initAudio();
    const buf = new Uint8Array(await file.arrayBuffer());
    if (file.name.toLowerCase().includes("neogeo")) {
      const db = await loadDumpedBiosFromBytes(buf, true);
      biosMode = "neogeo";
      localStorage.setItem("rb_bios_mode", "neogeo");
      syncBiosButton();
      if (lastCartZipBytes) await bootZipBytes(lastCartZipBytes, false);
      else showToast(`BIOS READY: ${db.name.toUpperCase()}`);
      return;
    }
    await bootZipBytes(buf, true);
  } catch (err) {
    showToast("ERR: " + err.message);
  }
}
document.getElementById("btn-drop-select").onclick = () => { fileEl.value = ""; fileEl.click(); };
document.getElementById("btn-insert-rom").onclick = () => { fileEl.value = ""; fileEl.click(); };
fileEl.onchange = (e) => handleZipFile(e.target.files?.[0]);

let dragDepth = 0;
window.addEventListener("dragenter", (e) => {
  e.preventDefault();
  dragDepth++;
  romDrop.classList.add("dragover");
});
window.addEventListener("dragleave", (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) romDrop.classList.remove("dragover");
});
window.addEventListener("dragover", (e) => { e.preventDefault(); });
window.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  romDrop.classList.remove("dragover");
  const f = e.dataTransfer?.files?.[0];
  if (f) handleZipFile(f);
});

document.getElementById("btn-pause").onclick = togglePause;
document.getElementById("btn-reset").onclick = resetGame;
document.getElementById("btn-save").onclick = quickSave;
document.getElementById("btn-load").onclick = quickLoad;
const btnHdEl = document.getElementById("btn-hd");
function applyHd(on) {
  presenter.setEnhanced(on);
  screenWrap.classList.toggle("hd", on);
  btnHdEl.textContent = on ? "HD: ON" : "HD: OFF";
  btnHdEl.classList.toggle("active", on);
  localStorage.setItem("rb_hd", on ? "1" : "0");
}
btnHdEl.onclick = () => applyHd(!presenter.enhanced);
applyHd(localStorage.getItem("rb_hd") !== "0");
document.getElementById("btn-scanlines").onclick = (e) => {
  const on = screenWrap.classList.toggle("crt");
  e.currentTarget.textContent = on ? "CRT: ON" : "CRT: OFF";
  e.currentTarget.classList.toggle("active", on);
};
const btnBiosEl = document.getElementById("btn-bios");
const biosFileEl = document.getElementById("bios-file");
function syncBiosButton() {
  const isNeo = biosMode === "neogeo";
  btnBiosEl.textContent = isNeo ? "BIOS: NEOGEO" : "BIOS: OPEN";
  btnBiosEl.classList.toggle("active", isNeo);
}
syncBiosButton();
btnBiosEl.onclick = async () => {
  await apu.initAudio();
  if (biosMode === "open") {
    try {
      const db = await ensureDumpedBios();
      if (db) {
        biosMode = "neogeo";
        localStorage.setItem("rb_bios_mode", "neogeo");
        syncBiosButton();
        if (lastCartZipBytes) await bootZipBytes(lastCartZipBytes, false);
        else showToast(`BIOS: ${db.name.toUpperCase()}`);
      } else {
        biosFileEl.value = "";
        biosFileEl.click();
      }
    } catch (err) {
      showToast("BIOS ERR: " + err.message);
    }
  } else {
    biosMode = "open";
    localStorage.setItem("rb_bios_mode", "open");
    syncBiosButton();
    if (lastCartZipBytes) await bootZipBytes(lastCartZipBytes, false);
    else showToast("BIOS: OPEN (NEOPEN)");
  }
};
biosFileEl.onchange = async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  try {
    await apu.initAudio();
    const buf = new Uint8Array(await f.arrayBuffer());
    const db = await loadDumpedBiosFromBytes(buf, true);
    biosMode = "neogeo";
    localStorage.setItem("rb_bios_mode", "neogeo");
    syncBiosButton();
    if (lastCartZipBytes) await bootZipBytes(lastCartZipBytes, false);
    else showToast(`BIOS READY: ${db.name.toUpperCase()}`);
  } catch (err) {
    showToast("BIOS ERR: " + err.message);
  }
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
btnFullscreenEl.onclick = () => {
  const cab = document.getElementById("cabinet");
  if (document.fullscreenElement) document.exitFullscreen();
  else cab.requestFullscreen?.();
};
document.addEventListener("fullscreenchange", () => {
  btnFullscreenEl.textContent = document.fullscreenElement ? "Exit Full" : "Full";
});
btnMuteEl.onclick = (e) => {
  apu.setMuted(!apu.muted);
  e.currentTarget.textContent = apu.muted ? "Unmute" : "Mute";
  e.currentTarget.classList.toggle("active", apu.muted);
  localStorage.setItem("rb_muted", apu.muted ? "1" : "0");
};
volSliderEl.oninput = (e) => {
  const vol = parseFloat(e.target.value);
  apu.setVolume(vol);
  localStorage.setItem("rb_volume", String(vol));
};
const savedVol = localStorage.getItem("rb_volume");
if (savedVol !== null) {
  const vol = parseFloat(savedVol);
  if (!Number.isNaN(vol)) {
    volSliderEl.value = String(vol);
    apu.setVolume(vol);
  }
}
if (localStorage.getItem("rb_muted") === "1") {
  apu.setMuted(true);
  btnMuteEl.textContent = "Unmute";
  btnMuteEl.classList.add("active");
}
document.getElementById("btn-clear-cache").onclick = async () => {
  await clearCachedRom();
  cpu = null;
  running = false;
  paused = false;
  saveSlot = null;
  lastRecordedScore = 0;
  sessionCheated = false;
  lastSramSnapshot = null;
  apu.reset();
  setCartStatus(false);
  presenter.clear();
  lastHudScore = "000000";
  lastHudLives = "--";
  lastHudStage = "--";
  hudScoreEl.textContent = lastHudScore;
  hudLivesEl.textContent = lastHudLives;
  hudStageEl.textContent = lastHudStage;
  syncScoreLabel();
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

function scheduleLoop() {
  if (!rafId && running && !paused) {
    rafId = requestAnimationFrame(loop);
  }
}

function sramDirty(sram) {
  if (!lastSramSnapshot || lastSramSnapshot.length !== sram.length) return true;
  for (let i = 0; i < sram.length; i++) {
    if (sram[i] !== lastSramSnapshot[i]) return true;
  }
  return false;
}

function loop(now) {
  rafId = 0;
  if (!running || !cpu || paused) return;

  const dt = Math.min(now - lastTime, FRAME_MS * 3);
  lastTime = now;

  input.pollGamepad();
  accum += dt;
  let stepped = false;
  while (accum >= FRAME_MS) {
    cpu.stepFrame();
    accum -= FRAME_MS;
    stepped = true;
    fpsFrames++;
    if (++sramTick >= 180) {
      sramTick = 0;
      if (sramDirty(cpu.sram)) {
        saveSram(cpu.sram);
        lastSramSnapshot = new Uint8Array(cpu.sram);
      }
    }
  }
  if (stepped) {
    presenter.present(gpu.frameBuffer);
    updateHudNow();
  }
  if (now - fpsLast >= 1000) {
    fpsEl.textContent = `${fpsFrames} FPS`;
    fpsFrames = 0;
    fpsLast = now;
  }
  scheduleLoop();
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
    try {
      await bootZipBytes(decodeBase64(EMBEDDED_ZIP_B64), false);
    } catch (err) {
      setCartStatus(false);
      showToast("ERR: " + err.message);
    }
  } else {
    const cached = await loadCachedRom();
    if (cached && cached.length > 1024) {
      try {
        await bootZipBytes(cached, false);
      } catch {
        await clearCachedRom();
        setCartStatus(false);
      }
    } else {
      setCartStatus(false);
    }
  }
}

if (typeof window !== "undefined" && (location.protocol === "file:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
  window.__rb = {
    get cpu() { return cpu; },
    cheats, gpu, apu, input, presenter,
    get running() { return running; },
    get paused() { return paused; },
    get sessionCheated() { return sessionCheated; },
  };
}

initBoot().catch((err) => {
  console.error("Boot failed:", err);
  showToast("BOOT ERR: " + err.message);
});
