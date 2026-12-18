// IndexedDB ZIP caching, localStorage persistence, SRAM backup, and Supabase Global Leaderboard

const DB_NAME = "RetroBomberDB";
const DB_VERSION = 1;
const STORE_ROMS = "roms";
const KEY_ROM = "last_zip";
const KEY_BIOS_ZIP = "last_bios_zip";

const KEY_PLAYER_NAME = "rb_player_name";
const KEY_SCORES = "rb_scoreboard";
const KEY_UNSYNCED = "rb_unsynced_scores";
const KEY_KEYS = "rb_keybindings";
const KEY_LAYOUT = "rb_layout";
const KEY_SRAM = "rb_sram";

const SUPABASE_URL = "https://xiixeznkfzhntwdaxosz.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_qIOgK3V7fx4WBv-VnWHcJg_bySkrX4X";
const SB_HEADERS = {
  apikey: SUPABASE_ANON_KEY,
  Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
  "Content-Type": "application/json",
};

function openDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_ROMS)) {
        db.createObjectStore(STORE_ROMS);
      }
    };
    req.onblocked = () => reject(new Error("IndexedDB blocked"));
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
}

async function dbPut(key, val) {
  let db = null;
  try {
    db = await openDB();
    await new Promise((res, rej) => {
      const tx = db.transaction(STORE_ROMS, "readwrite");
      tx.objectStore(STORE_ROMS).put(val, key);
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
  } catch { /* ignore */ } finally {
    if (db) db.close();
  }
}

async function dbGetBytes(key) {
  let db = null;
  try {
    db = await openDB();
    const data = await new Promise((res, rej) => {
      const tx = db.transaction(STORE_ROMS, "readonly");
      const req = tx.objectStore(STORE_ROMS).get(key);
      req.onsuccess = () => res(req.result || null);
      req.onerror = () => rej(req.error);
    });
    return data ? new Uint8Array(data) : null;
  } catch {
    return null;
  } finally {
    if (db) db.close();
  }
}

async function dbDelete(key) {
  let db = null;
  try {
    db = await openDB();
    await new Promise((res, rej) => {
      const tx = db.transaction(STORE_ROMS, "readwrite");
      tx.objectStore(STORE_ROMS).delete(key);
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
  } catch { /* ignore */ } finally {
    if (db) db.close();
  }
}

export async function cacheRom(bytes) {
  await dbPut(KEY_ROM, new Uint8Array(bytes));
}

export async function loadCachedRom() {
  return dbGetBytes(KEY_ROM);
}

export async function clearCachedRom() {
  await dbDelete(KEY_ROM);
}

export async function cacheBiosZip(bytes) {
  await dbPut(KEY_BIOS_ZIP, new Uint8Array(bytes));
}

export async function loadCachedBiosZip() {
  return dbGetBytes(KEY_BIOS_ZIP);
}

export async function clearCachedBiosZip() {
  await dbDelete(KEY_BIOS_ZIP);
}

export function getPlayerName() {
  try { return localStorage.getItem(KEY_PLAYER_NAME) || ""; } catch { return ""; }
}

export function setPlayerName(name) {
  try { localStorage.setItem(KEY_PLAYER_NAME, name); } catch { /* ignore */ }
}

export function loadKeybindings() {
  try {
    const raw = localStorage.getItem(KEY_KEYS);
    const layout = localStorage.getItem(KEY_LAYOUT) || "AZERTY";
    return { keyMap: raw ? JSON.parse(raw) : null, layout };
  } catch {
    return { keyMap: null, layout: "AZERTY" };
  }
}

export function saveKeybindings(keyMap, layout) {
  try {
    localStorage.setItem(KEY_KEYS, JSON.stringify(keyMap));
    localStorage.setItem(KEY_LAYOUT, layout);
  } catch { /* ignore */ }
}

export function loadSram() {
  const sram = new Uint8Array(0x10000);
  try {
    const b64 = localStorage.getItem(KEY_SRAM);
    if (b64) {
      const bin = atob(b64);
      for (let i = 0; i < Math.min(bin.length, sram.length); i++) sram[i] = bin.charCodeAt(i);
    }
  } catch { /* ignore */ }
  return sram;
}

export function saveSram(sram) {
  try {
    const CHUNK = 0x4000;
    const parts = [];
    for (let i = 0; i < sram.length; i += CHUNK) {
      parts.push(String.fromCharCode.apply(null, sram.subarray(i, Math.min(i + CHUNK, sram.length))));
    }
    localStorage.setItem(KEY_SRAM, btoa(parts.join("")));
  } catch { /* ignore */ }
}

export function getLocalScores() {
  try {
    const raw = localStorage.getItem(KEY_SCORES);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveLocalScores(list) {
  try { localStorage.setItem(KEY_SCORES, JSON.stringify(list)); } catch { /* ignore */ }
}

function getUnsyncedScores() {
  try {
    const raw = localStorage.getItem(KEY_UNSYNCED);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveUnsyncedScores(list) {
  try { localStorage.setItem(KEY_UNSYNCED, JSON.stringify(list)); } catch { /* ignore */ }
}

function mergeScores(...lists) {
  const best = new Map();
  for (const list of lists) {
    for (const item of list) {
      if (!item || item.cheated) continue;
      const name = String(item.name || "").trim().slice(0, 12).toUpperCase();
      const score = Number(item.score) || 0;
      const stage = Math.max(1, Number(item.stage) || 1);
      if (!name || score <= 0) continue;
      const prev = best.get(name);
      if (!prev || score > prev.score) {
        best.set(name, { name, score, stage, updated_at: item.updated_at || new Date().toISOString() });
      }
    }
  }
  return [...best.values()]
    .sort((a, b) => b.score - a.score || (Date.parse(a.updated_at) || 0) - (Date.parse(b.updated_at) || 0))
    .slice(0, 10);
}

function queueUnsyncedScore(entry) {
  const list = getUnsyncedScores();
  const idx = list.findIndex((u) => u.name === entry.name);
  if (idx >= 0) {
    if (entry.score > list[idx].score) list[idx] = entry;
  } else {
    list.push(entry);
  }
  saveUnsyncedScores(list);
}

async function postScoreRpc(entry) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/submit_retrobomber_score`, {
    method: "POST",
    headers: SB_HEADERS,
    body: JSON.stringify({
      p_name: entry.name,
      p_score: entry.score,
      p_stage: entry.stage,
      p_cheated: false,
    }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

let submitTimer = null;

export function recordScore(name, score, stage, cheated = false, onUpdate = null) {
  if (cheated) return;
  const cleanName = String(name || "").trim().slice(0, 12).toUpperCase();
  if (!cleanName || score <= 0 || score % 10 !== 0) return;
  const entry = { name: cleanName, score, stage: Math.max(1, stage | 0), updated_at: new Date().toISOString() };
  const merged = mergeScores(getLocalScores(), [entry]);
  saveLocalScores(merged);
  queueUnsyncedScore(entry);
  if (onUpdate) onUpdate(merged);

  clearTimeout(submitTimer);
  submitTimer = setTimeout(async () => {
    try {
      const remote = await postScoreRpc(entry);
      const unsynced = getUnsyncedScores().filter((u) => !(u.name === entry.name && u.score <= entry.score));
      saveUnsyncedScores(unsynced);
      if (Array.isArray(remote)) {
        const next = mergeScores(remote, unsynced);
        saveLocalScores(next);
        if (onUpdate) onUpdate(next, true);
      }
    } catch { /* stays in rb_unsynced_scores */ }
  }, 1200);
}

export async function fetchGlobalScores() {
  const localCandidates = mergeScores(getLocalScores(), getUnsyncedScores());
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/retrobomber_scores?select=name,score,stage,updated_at&cheated=eq.false&order=score.desc,updated_at.asc&limit=10`,
      { headers: SB_HEADERS }
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    let remote = await res.json();
    const remoteMap = new Map(remote.map((r) => [r.name, r.score]));
    const minTop10 = remote.length >= 10 ? remote[9].score : 0;
    const stillUnsynced = [];
    for (const cand of localCandidates) {
      if (cand.score <= 0 || cand.score % 10 !== 0) continue;
      const rBest = remoteMap.get(cand.name) || 0;
      if (cand.score > rBest && (remote.length < 10 || cand.score > minTop10)) {
        try {
          const updated = await postScoreRpc(cand);
          if (Array.isArray(updated)) remote = updated;
        } catch {
          stillUnsynced.push(cand);
        }
      } else if (cand.score > rBest) {
        stillUnsynced.push(cand);
      }
    }
    saveUnsyncedScores(stillUnsynced);
    const merged = mergeScores(remote, stillUnsynced);
    saveLocalScores(merged);
    return { scores: merged, online: true };
  } catch {
    return { scores: localCandidates, online: false };
  }
}
