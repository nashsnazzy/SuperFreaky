// node web/test/mf.test.mjs <stock package .zip> [expected patched CM4 .bin]
// Uses the user's own firmware; nothing from Arturia is stored in the repo.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import * as mf from "../mf.js";
import { MODS } from "../mods/index.js";
const mod = id => MODS.find(m => m.id === id);

const [zipPath, patchedCm4] = process.argv.slice(2);
if (!zipPath) { console.error("usage: node web/test/mf.test.mjs <package.zip> [patched_CM4.bin]"); process.exit(2); }

const pkg = mf.loadPackage(await mf.readZip(readFileSync(zipPath)));
console.log("version", pkg.version, pkg.images.map(i => `${i.num}:${i.role}`).join(" "));

// Same block count as the captured stock update (25,370 for 5.0.1).
const blocks = pkg.images.reduce((s, i) => s + mf.blocksOf(i), 0);
console.log("data blocks", blocks);

// Protocol shape on a fake bootloader.
const t = mf.fakeTransport();
await mf.flashAll(t, pkg.images);
const outs = t.log.filter(r => r[0] === "out");
assert.equal(outs.filter(r => r[1] === 0xf4).map(r => r[2]).join(), "0,1,2,3,4,5,6");
assert.equal(outs.filter(r => r[1] === 0x01).length, blocks + 7);
assert.deepEqual(outs.at(-1).slice(0, 3), ["out", 0xf3, 0]);
const ins = t.log.filter(r => r[0] === "in").length;
assert.equal(ins, 1 + 2 * blocks + 7 + 1);
console.log("protocol OK:", outs.length, "OUT,", ins, "status polls");

// Patching.
const patched = mf.applyMods(pkg, [mod("controlz")]);
const cm4 = patched.images[0].data;
assert.equal(String.fromCharCode(...cm4.subarray(608656, 608664)), "Controlz");
assert.equal(pkg.images[0].data[608663], 0x73, "original must stay untouched");
if (patchedCm4) assert.deepEqual(cm4, new Uint8Array(readFileSync(patchedCm4)));
console.log("patch OK, CM4 checksum 0x" + cm4[1].toString(16));

// Zip round-trip.
const again = mf.loadPackage(await mf.readZip(mf.packageZip(patched)));
assert.deepEqual(again.images[0].data, cm4);
console.log("zip round-trip OK");

// One-finger chords: grows the CM4 image, branch at the keyboard note entry, hook appended.
{
  const both = mf.applyMods(pkg, [mod("controlz"), mod("one-finger-chords")]);
  const d = both.images[0].data, stock = pkg.images[0].data;
  const len = new DataView(d.buffer, d.byteOffset).getUint32(8, true);
  assert.equal(len, 0x99ce0 + 152);
  assert.equal(d.length % 64, 0);
  assert.ok(d.length >= 0x40 + len);
  assert.deepEqual([...d.subarray(0x40 + 0x401dc, 0x40 + 0x401e0)], [0x59, 0xf0, 0x80, 0xbd]);
  assert.deepEqual([...stock.subarray(0x40 + 0x401dc, 0x40 + 0x401e0)], [0x30, 0xb5, 0x04, 0x46]);
  assert.equal(String.fromCharCode(...d.subarray(608656, 608664)), "Controlz");
  // Everything else identical to stock.
  let diffs = 0;
  for (let i = 2; i < stock.length; i++) if (i !== 8 && i !== 9 && d[i] !== stock[i]) diffs++;
  assert.equal(diffs, 4 + 1 + 32 /* hook bytes that land on the old zero padding, nonzero ones only */ - countZeros(d, 0x40 + 0x99ce0, 32));
  mf.checkImage("cm4", d);
  const again = mf.loadPackage(await mf.readZip(mf.packageZip(both)));
  assert.deepEqual(again.images[0].data, d);
  console.log(`one-finger chords OK, CM4 ${stock.length} -> ${d.length} bytes, checksum 0x${d[1].toString(16)}`);
}
function countZeros(a, from, n) { let z = 0; for (let i = from; i < from + n; i++) if (a[i] === 0) z++; return z; }

// Wrong-version guard.
assert.throws(() => mf.applyMods({ ...pkg, version: "9.9.9" }, [mod("controlz")]));
// Order must not matter.
assert.deepEqual(mf.applyMods(pkg, [mod("one-finger-chords"), mod("controlz")]).images[0].data,
  mf.applyMods(pkg, [mod("controlz"), mod("one-finger-chords")]).images[0].data);
console.log("all tests passed");
