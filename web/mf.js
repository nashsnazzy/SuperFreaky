// SuperFreaky MiniFreak core: zip I/O, package validation, mod engine, DFU flashing.
// No dependencies. Runs in the browser (WebUSB) and in Node (tests).
// Protocol: see docs/MINIFREAK.md ("Flashing without Arturia software").

export const VID = 0x1c75;
export const PID = 0x0602;
export const DFU_INTERFACE = 1;
export const BLOCK = 64;
const HEADER = 0x40;

// ---------------------------------------------------------------- zip

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function inflateRaw(bytes) {
  const ds = new DecompressionStream("deflate-raw");
  const out = new Response(new Blob([bytes]).stream().pipeThrough(ds));
  return new Uint8Array(await out.arrayBuffer());
}

/** Read a zip into Map<basename, Uint8Array>. Folders and macOS metadata are ignored. */
export async function readZip(buf) {
  const u8 = new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("not a zip file");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const files = new Map();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("corrupt zip directory");
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const csize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    const base = name.split("/").pop();
    if (!base || name.startsWith("__MACOSX/") || base.startsWith(".")) continue;
    const lp = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const raw = u8.subarray(lp, lp + csize);
    let data;
    if (method === 0) data = raw.slice();
    else if (method === 8) data = await inflateRaw(raw);
    else throw new Error(`${name}: unsupported zip compression ${method}`);
    if (crc32(data) !== crc) throw new Error(`${name}: zip CRC mismatch (damaged download?)`);
    files.set(base, data);
  }
  return files;
}

/** Write an uncompressed ("stored") zip, entries in the given order, like Arturia's. */
export function writeZip(entries /* [name, Uint8Array][] */) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let off = 0;
  const dosTime = 0, dosDate = (2026 - 1980) << 9 | 1 << 5 | 1;
  for (const [name, data] of entries) {
    const nb = enc.encode(name), crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(10, dosTime, true);
    h.setUint16(12, dosDate, true); h.setUint32(14, crc, true); h.setUint32(18, data.length, true);
    h.setUint32(22, data.length, true); h.setUint16(26, nb.length, true);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true);
    c.setUint16(12, dosTime, true); c.setUint16(14, dosDate, true); c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, nb.length, true); c.setUint32(42, off, true);
    parts.push(new Uint8Array(h.buffer), nb, data);
    central.push(new Uint8Array(c.buffer), nb);
    off += 30 + nb.length + data.length;
  }
  const csize = central.reduce((s, b) => s + b.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true);
  e.setUint32(12, csize, true); e.setUint32(16, off, true);
  const all = [...parts, ...central, new Uint8Array(e.buffer)];
  const out = new Uint8Array(all.reduce((s, b) => s + b.length, 0));
  let q = 0;
  for (const b of all) { out.set(b, q); q += b.length; }
  return out;
}

// ---------------------------------------------------------------- package

export function xorChecksum(file) {
  let x = 0;
  for (let i = HEADER; i < file.length; i++) x ^= file[i];
  return x;
}

export function roleOf(fileName) {
  const stem = fileName.split("__")[0];
  return stem.startsWith("minifreak_") ? stem.slice("minifreak_".length) : stem;
}

/** Validate a MiniFreak package (Map from readZip). Returns {version, info, images[]}. */
export function loadPackage(files) {
  const infoRaw = files.get("info.json");
  if (!infoRaw) throw new Error("info.json not found: this is not a MiniFreak firmware package");
  const info = JSON.parse(new TextDecoder().decode(infoRaw));
  if (parseInt(info.vendorid, 16) !== VID || parseInt(info.productid, 16) !== PID)
    throw new Error(`not a MiniFreak package (vendor ${info.vendorid}, product ${info.productid})`);
  if (info.method !== "dfu") throw new Error(`unsupported update method ${info.method}`);
  const entries = [...info.images].sort((a, b) => a.image_num - b.image_num);
  if (entries.map(e => e.image_num).join() !== "0,1,2,3,4,5,6") throw new Error("expected images 0..6");
  const images = entries.map(e => {
    const data = files.get(e.file_name);
    if (!data) throw new Error(`missing image ${e.file_name}`);
    checkImage(e.file_name, data);
    return { num: e.image_num, fileName: e.file_name, role: roleOf(e.file_name), data };
  });
  return { version: info.version_number, info, infoRaw, images };
}

export function checkImage(name, data) {
  if (data.length < HEADER || data[0] !== 0x80) throw new Error(`${name}: bad image header`);
  const len = new DataView(data.buffer, data.byteOffset).getUint32(8, true);
  if (HEADER + len > data.length) throw new Error(`${name}: truncated image`);
  if (xorChecksum(data) !== data[1]) throw new Error(`${name}: checksum mismatch`);
}

// ---------------------------------------------------------------- mods
// A mod is plain data (see web/mods/README.md): for each firmware version it supports, a list of
// byte edits per chip. Every "from" byte is checked before anything changes, so a mod can never land
// on the wrong build. Edits with no "from" may only write into free (all-zero) space, which can extend
// an image past its stock end, up to GROW_LIMIT.

/** "30b5 0446" -> [0x30, 0xb5, 0x04, 0x46] */
export const hex = s => {
  const t = s.replace(/\s+/g, "");
  if (!/^([0-9a-f]{2})*$/i.test(t)) throw new Error(`bad hex string "${s}"`);
  return Array.from(t.match(/../g) ?? [], b => parseInt(b, 16));
};

// Largest payload (bytes after the 64-byte header) a mod may grow an image to. Only the CM4 image
// has been checked: its payload starts at 0x08120000 and 0xa0000 keeps it inside the flash sector
// the stock image already ends in (sector 5, ends at 0x081c0000). Other chips may not grow.
export const GROW_LIMIT = { main_CM4: 0xa0000 };

const STATUSES = ["test", "experimental", "beta", "stable"];

/** Throws if a mod definition is malformed. Returns the mod. */
export function validateMod(mod) {
  const where = `mod "${mod?.id ?? "?"}"`;
  if (!/^[a-z0-9][a-z0-9-]*$/.test(mod?.id ?? "")) throw new Error(`${where}: id must be lowercase letters, digits and dashes`);
  for (const k of ["name", "version", "summary"]) if (typeof mod[k] !== "string" || !mod[k]) throw new Error(`${where}: missing ${k}`);
  if (!STATUSES.includes(mod.status)) throw new Error(`${where}: status must be one of ${STATUSES.join(", ")}`);
  if (!mod.firmware || !Object.keys(mod.firmware).length) throw new Error(`${where}: no supported firmware`);
  for (const [fw, chips] of Object.entries(mod.firmware)) {
    for (const [role, edits] of Object.entries(chips)) {
      if (!Array.isArray(edits) || !edits.length) throw new Error(`${where} ${fw} ${role}: no edits`);
      for (const e of edits) {
        if (!Number.isInteger(e.at) || e.at < HEADER) throw new Error(`${where} ${fw} ${role}: edit offset must be >= 0x40 (after the header)`);
        const to = hex(e.to);
        if (!to.length) throw new Error(`${where} ${fw} ${role}: empty edit`);
        if (e.from !== undefined && hex(e.from).length !== to.length)
          throw new Error(`${where} ${fw} ${role}: "from" and "to" differ in length at 0x${e.at.toString(16)}`);
      }
    }
  }
  for (const k of ["conflicts", "requires"]) if (mod[k] && !Array.isArray(mod[k])) throw new Error(`${where}: ${k} must be a list`);
  return mod;
}

/** Byte ranges a mod touches in one firmware version: [{role, start, end}] (end exclusive). */
export function rangesOf(mod, version) {
  return Object.entries(mod.firmware[version] ?? {}).flatMap(([role, edits]) =>
    edits.map(e => ({ role, start: e.at, end: e.at + hex(e.to).length })));
}

export const supports = (mod, version) => !!mod.firmware[version];

/**
 * Problems with a selection of mods for one firmware version, as human-readable strings.
 * Empty array = the selection can be built.
 */
export function selectionProblems(mods, version) {
  const out = [];
  const ids = new Set(mods.map(m => m.id));
  for (const m of mods) {
    if (!supports(m, version)) out.push(`“${m.name}” doesn't support firmware ${version} (it supports ${Object.keys(m.firmware).join(", ")}).`);
    for (const r of m.requires ?? []) if (!ids.has(r)) out.push(`“${m.name}” needs the mod “${r}”.`);
  }
  for (let i = 0; i < mods.length; i++) for (let j = i + 1; j < mods.length; j++) {
    const a = mods[i], b = mods[j];
    if (a.conflicts?.includes(b.id) || b.conflicts?.includes(a.id)) { out.push(`“${a.name}” and “${b.name}” can't be used together.`); continue; }
    const rb = rangesOf(b, version);
    const hit = rangesOf(a, version).find(x => rb.some(y => y.role === x.role && x.start < y.end && y.start < x.end));
    if (hit) out.push(`“${a.name}” and “${b.name}” both change ${hit.role} near 0x${hit.start.toString(16)}, so they can't be used together.`);
  }
  return out;
}

/** Apply mods to a package (never modifies the input). Returns a new package with .mods = ids. */
export function applyMods(pkg, mods) {
  const problems = selectionProblems(mods, pkg.version);
  if (problems.length) throw new Error(problems.join(" "));
  const images = pkg.images.map(img => ({ ...img, data: img.data.slice() }));
  const touched = new Set();
  for (const mod of mods) {
    for (const [role, edits] of Object.entries(mod.firmware[pkg.version])) {
      const img = images.find(i => i.role === role);
      if (!img) throw new Error(`“${mod.name}”: no ${role} image in this package`);
      const len = () => new DataView(img.data.buffer, img.data.byteOffset).getUint32(8, true);
      const end = Math.max(...edits.map(e => e.at + hex(e.to).length));
      if (end > HEADER + len()) {
        // Growing: only into zero space, never past the checked limit; keep the 64-byte file padding.
        if (!GROW_LIMIT[role] || end > HEADER + GROW_LIMIT[role])
          throw new Error(`“${mod.name}”: would grow ${role} past what is known to be safe; refusing`);
        const size = Math.ceil(end / 64) * 64;
        if (size > img.data.length) { const g = new Uint8Array(size); g.set(img.data); img.data = g; }
        new DataView(img.data.buffer, img.data.byteOffset).setUint32(8, end - HEADER, true);
      }
      for (const e of edits) {
        const to = hex(e.to), from = e.from === undefined ? to.map(() => 0) : hex(e.from);
        from.forEach((b, k) => {
          if (img.data[e.at + k] !== b)
            throw new Error(`“${mod.name}”: unexpected bytes in ${role} at 0x${(e.at + k).toString(16)}` +
              (e.from === undefined ? " (expected free space)" : "") + "; refusing");
        });
        img.data.set(to, e.at);
      }
      touched.add(img);
    }
  }
  for (const img of touched) { img.data[1] = xorChecksum(img.data); checkImage(img.fileName, img.data); }
  return { ...pkg, images, mods: mods.map(m => m.id) };
}

export function packageZip(pkg) {
  return writeZip([["info.json", pkg.infoRaw], ...pkg.images.map(i => [i.fileName, i.data])]);
}

// ---------------------------------------------------------------- DFU

const DFU_DNLOAD = 0x01, DFU_GETSTATUS = 0x03, DFU_CLRSTATUS = 0x04;
const ENTER_BOOTLOADER = 0xf2, FINALISE = 0xf3, SELECT_IMAGE = 0xf4;
const STATES = ["appIDLE", "appDETACH", "dfuIDLE", "dfuDNLOAD-SYNC", "dfuDNBUSY", "dfuDNLOAD-IDLE",
  "dfuMANIFEST-SYNC", "dfuMANIFEST", "dfuMANIFEST-WAIT-RESET", "dfuUPLOAD-IDLE", "dfuERROR"];
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Transport over a WebUSB USBDevice (opened, interfaces claimed by the caller). */
export function webUsbTransport(device) {
  const setup = (request, value, index) => ({ requestType: "class", recipient: "interface", request, value, index });
  return {
    async out(request, value, index, data = new Uint8Array(0)) {
      const r = await device.controlTransferOut(setup(request, value, index), data);
      if (r.status !== "ok") throw new Error(`USB request 0x${request.toString(16)} ${r.status}`);
    },
    async in(request, value, index, length) {
      const r = await device.controlTransferIn(setup(request, value, index), length);
      if (r.status !== "ok") throw new Error(`USB request 0x${request.toString(16)} ${r.status}`);
      return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
    },
  };
}

export async function getStatus(t) {
  const s = await t.in(DFU_GETSTATUS, 0, 0, 6);
  if (s.length < 6) throw new Error("short DFU status reply");
  return { status: s[0], pollMs: s[1] | s[2] << 8 | s[3] << 16, state: s[4], name: STATES[s[4]] ?? String(s[4]) };
}

async function waitReady(t, polls) {
  const deadline = Date.now() + 10000;
  for (let n = 1; ; n++) {
    const st = await getStatus(t);
    if (st.status !== 0 || st.state === 10) throw new Error(`device reported a DFU error (status ${st.status}, ${st.name})`);
    if (st.state === 2 || st.state === 5) { if (n >= polls) return st; }
    else if (st.state !== 3 && st.state !== 4) throw new Error(`unexpected DFU state ${st.name}`);
    if (Date.now() > deadline) throw new Error("device stayed busy for 10 s");
    if (st.pollMs) await sleep(Math.min(st.pollMs, 1000));
  }
}

export const blocksOf = img => Math.ceil(img.data.length / BLOCK);

/** Flash all images. onProgress(img, doneBlocks, imgBlocks, doneTotal, total). */
export async function flashAll(t, images, { onProgress = () => {}, log = () => {} } = {}) {
  let st = await getStatus(t);
  if (st.state === 10 || st.status !== 0) {
    log(`device in ${st.name}; clearing status`);
    await t.out(DFU_CLRSTATUS, 0, 0);
    st = await getStatus(t);
  }
  if (st.state !== 2 && st.state !== 5) throw new Error(`bootloader not ready (${st.name})`);
  const total = images.reduce((s, i) => s + blocksOf(i), 0);
  let done = 0;
  for (const img of images) {
    const n = blocksOf(img);
    log(`image ${img.num} ${img.role}: ${img.data.length} bytes`);
    await t.out(SELECT_IMAGE, img.num, 0);
    for (let b = 0; b < n; b++) {
      await t.out(DFU_DNLOAD, b, 0, img.data.subarray(b * BLOCK, (b + 1) * BLOCK));
      await waitReady(t, 2);
      done++;
      onProgress(img, b + 1, n, done, total);
    }
    await t.out(DFU_DNLOAD, n, 0);
    await waitReady(t, 1);
  }
  log("finalising; the MiniFreak will reboot");
  await t.out(FINALISE, 0, 0);
  try { await getStatus(t); } catch { /* already rebooting */ }
}

/** Ask a MiniFreak in normal mode to reboot into its bootloader. */
export async function enterBootloader(t, dfuInterface = DFU_INTERFACE) {
  try { await t.out(ENTER_BOOTLOADER, 0, dfuInterface); } catch { /* it may drop off the bus first */ }
}

/** "bootloader" | "normal" | "unknown", from the DFU interface protocol (2 = DFU mode, 1 = runtime). */
/** The DFU interface (class 0xFE, subclass 1) of a USBDevice, or null. */
export function dfuInterfaceOf(device) {
  const cfg = device.configuration ?? device.configurations?.[0];
  for (const intf of cfg?.interfaces ?? []) {
    const alt = intf.alternate ?? intf.alternates?.[0];
    if (alt && alt.interfaceClass === 0xfe && alt.interfaceSubclass === 1)
      return { number: intf.interfaceNumber, protocol: alt.interfaceProtocol };
  }
  return null;
}
export function modeOf(device) {
  if (device.vendorId !== VID) return "unknown";
  const dfu = dfuInterfaceOf(device);
  if (!dfu) return "unknown";
  return dfu.protocol === 2 ? "bootloader" : "normal";
}

// Interface classes Chrome refuses to hand to a web page (WebUSB "protected" classes).
export const PROTECTED_CLASSES = { 0x01: "Audio/MIDI", 0x03: "HID", 0x08: "Mass storage", 0x0b: "Smart card",
  0x0e: "Video", 0x10: "Audio/Video", 0xe0: "Wireless controller" };
export const CLASS_NAMES = { ...PROTECTED_CLASSES, 0x02: "CDC", 0x0a: "CDC data", 0xfe: "Application (DFU)",
  0xff: "Vendor specific" };

/** A recording fake bootloader, for tests and dry runs. */
export function fakeTransport() {
  const log = [];
  return {
    log,
    async out(request, value, index, data = new Uint8Array(0)) { log.push(["out", request, value, index, data.length]); },
    async in(request, value, index, length) { log.push(["in", request, value, index, length]); return new Uint8Array([0, 0, 0, 0, 2, 0]); },
  };
}
