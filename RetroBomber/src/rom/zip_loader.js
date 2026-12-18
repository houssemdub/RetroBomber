// Minimal zero-dependency ZIP reader for Neo Geo MVS ROM sets (supports Store=0 and Deflate=8).

const MAX_UNCOMPRESSED_SIZE = 64 * 1024 * 1024; // 64 MB cap against Zip Bombs
const TEXT_DECODER = new TextDecoder();
const NEEDED_ROMS = new Set([
  "093-p1.p1", "093-p1.bin",
  "093-s1.s1", "093-s1.bin",
  "093-c1.c1", "093-c1.bin",
  "093-c2.c2", "093-c2.bin",
  "093-c3.c3", "093-c3.bin",
  "093-c4.c4", "093-c4.bin",
  "093-m1.m1", "093-m1.bin",
  "093-v1.v1", "093-v1.bin",
  "093-v2.v2", "093-v2.bin",
]);

function zipReadU16(b, o) {
  return b[o] | (b[o + 1] << 8);
}

function zipReadU32(b, o) {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

async function inflateRaw(compressed) {
  if (typeof DecompressionStream !== "undefined") {
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    writer.write(compressed);
    writer.close();
    const out = await new Response(ds.readable).arrayBuffer();
    return new Uint8Array(out);
  }
  // Node.js fallback for headless verification
  const zlib = await import("node:zlib");
  return new Uint8Array(zlib.inflateRawSync(compressed));
}

export async function parseZipEntries(zipBytes, allowedNames = NEEDED_ROMS) {
  const bytes = zipBytes instanceof Uint8Array ? zipBytes : new Uint8Array(zipBytes);
  // Find End of Central Directory (PK\x05\x06)
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4B && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Invalid ZIP: EOCD not found");

  const cdCount = zipReadU16(bytes, eocd + 10);
  const cdOffset = zipReadU32(bytes, eocd + 16);
  if (cdOffset >= bytes.length) throw new Error("Invalid ZIP: central directory out of bounds");

  const tasks = [];
  let ptr = cdOffset;
  for (let idx = 0; idx < cdCount; idx++) {
    if (ptr + 46 > bytes.length || zipReadU32(bytes, ptr) !== 0x02014B50) break;
    const method = zipReadU16(bytes, ptr + 10);
    const compSize = zipReadU32(bytes, ptr + 20);
    const uncompSize = zipReadU32(bytes, ptr + 24);
    const nameLen = zipReadU16(bytes, ptr + 28);
    const extraLen = zipReadU16(bytes, ptr + 30);
    const commentLen = zipReadU16(bytes, ptr + 32);
    const localHeaderOff = zipReadU32(bytes, ptr + 42);
    if (ptr + 46 + nameLen + extraLen + commentLen > bytes.length) break;
    const name = TEXT_DECODER.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/") || name.endsWith("\\")) continue;
    const baseName = name.split(/[\\/]/).pop().toLowerCase();
    if (allowedNames && !allowedNames.has(baseName)) continue;
    if (compSize === 0 && uncompSize === 0) continue;
    if (uncompSize > MAX_UNCOMPRESSED_SIZE) {
      throw new Error(`ZIP entry ${baseName} exceeds 64 MB limit`);
    }
    if (localHeaderOff + 30 > bytes.length || zipReadU32(bytes, localHeaderOff) !== 0x04034B50) continue;
    const lNameLen = zipReadU16(bytes, localHeaderOff + 26);
    const lExtraLen = zipReadU16(bytes, localHeaderOff + 28);
    const dataStart = localHeaderOff + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > bytes.length) {
      throw new Error(`ZIP entry ${baseName} data out of bounds`);
    }
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);
    tasks.push({ baseName, method, rawSlice });
  }

  const entries = new Map();
  await Promise.all(
    tasks.map(async ({ baseName, method, rawSlice }) => {
      let data;
      if (method === 0) {
        data = new Uint8Array(rawSlice);
      } else if (method === 8) {
        data = await inflateRaw(rawSlice);
      } else {
        throw new Error(`Unsupported ZIP compression method ${method} for ${baseName}`);
      }
      if (data.length > MAX_UNCOMPRESSED_SIZE) {
        throw new Error(`ZIP entry ${baseName} decompressed size exceeds 64 MB limit`);
      }
      entries.set(baseName, data);
    })
  );
  return entries;
}

export function swab16(bytes) {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    out[i] = bytes[i + 1];
    out[i + 1] = bytes[i];
  }
  if (bytes.length & 1) out[bytes.length - 1] = bytes[bytes.length - 1];
  return out;
}

export function decodeBase64(b64) {
  if (typeof atob === "function") {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, "base64"));
}

export function extractNeoGeoBiosFromZip(entries) {
  const priority = [
    "uni-bios_4_0.rom", "uni-bios_3_3.rom", "uni-bios_3_2.rom", "uni-bios_3_1.rom",
    "uni-bios_3_0.rom", "uni-bios_2_3.rom", "neo-epo.bin", "neo-po.bin",
    "sp-s2.sp1", "sp-u2.sp1", "sp-e.sp1", "sp-j2.sp1", "neopen.sp1",
  ];
  let chosenName = null;
  let raw = null;
  for (const name of priority) {
    if (entries.has(name) && entries.get(name).length === 0x20000) {
      chosenName = name;
      raw = entries.get(name);
      break;
    }
  }
  if (!raw) {
    for (const [name, data] of entries.entries()) {
      if (data.length === 0x20000 && ((data[0] === 0x10 && data[1] === 0x00) || (data[0] === 0x00 && data[1] === 0x10))) {
        chosenName = name;
        raw = data;
        break;
      }
    }
  }
  if (!raw) throw new Error("No compatible 128KB 68k BIOS found in neogeo.zip");
  const bytes = (raw[0] === 0x10 && raw[1] === 0x00) ? swab16(raw) : new Uint8Array(raw);
  return { name: chosenName, bytes };
}

export function extractNeoBombeRomSet(entries) {
  const pick = (...names) => {
    for (const n of names) {
      if (entries.has(n)) return entries.get(n);
    }
    return null;
  };
  const p1 = pick("093-p1.p1", "093-p1.bin");
  const s1 = pick("093-s1.s1", "093-s1.bin");
  const c1 = pick("093-c1.c1", "093-c1.bin");
  const c2 = pick("093-c2.c2", "093-c2.bin");
  const c3 = pick("093-c3.c3", "093-c3.bin");
  const c4 = pick("093-c4.c4", "093-c4.bin");
  const m1 = pick("093-m1.m1", "093-m1.bin");
  const v1 = pick("093-v1.v1", "093-v1.bin");
  const v2 = pick("093-v2.v2", "093-v2.bin");

  if (!p1 || !s1 || !c1 || !c2) {
    throw new Error("Missing required Neo Bomberman ROMs (093-p1.p1, 093-s1.s1, 093-c1.c1, 093-c2.c2)");
  }

  return {
    pRom: swab16(p1),
    sRom: s1,
    cPairs: c3 && c4 ? [[c1, c2], [c3, c4]] : [[c1, c2]],
    mRom: m1 || new Uint8Array(0),
    vRom: concatV(v1, v2),
  };
}

function concatV(v1, v2) {
  if (!v1) return new Uint8Array(0);
  if (!v2) return v1;
  const out = new Uint8Array(v1.length + v2.length);
  out.set(v1, 0);
  out.set(v2, v1.length);
  return out;
}
