// Minimal zero-dependency ZIP reader for Neo Geo MVS ROM sets (supports Store=0 and Deflate=8).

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

export async function parseZipEntries(zipBytes) {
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
  const entries = new Map();

  let ptr = cdOffset;
  for (let idx = 0; idx < cdCount; idx++) {
    if (zipReadU32(bytes, ptr) !== 0x02014B50) break;
    const method = zipReadU16(bytes, ptr + 10);
    const compSize = zipReadU32(bytes, ptr + 20);
    const nameLen = zipReadU16(bytes, ptr + 28);
    const extraLen = zipReadU16(bytes, ptr + 30);
    const commentLen = zipReadU16(bytes, ptr + 32);
    const localHeaderOff = zipReadU32(bytes, ptr + 42);
    const name = new TextDecoder().decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/")) continue;
    if (zipReadU32(bytes, localHeaderOff) !== 0x04034B50) continue;
    const lNameLen = zipReadU16(bytes, localHeaderOff + 26);
    const lExtraLen = zipReadU16(bytes, localHeaderOff + 28);
    const dataStart = localHeaderOff + 30 + lNameLen + lExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);

    let data;
    if (method === 0) {
      data = new Uint8Array(rawSlice);
    } else if (method === 8) {
      data = await inflateRaw(rawSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }
    const baseName = name.split("/").pop().toLowerCase();
    entries.set(baseName, data);
  }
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
