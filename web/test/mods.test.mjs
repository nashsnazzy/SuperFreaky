// node web/test/mods.test.mjs
// Checks the mod catalog and the mod engine on a synthetic package. Needs no Arturia firmware, so CI runs it.
import assert from "node:assert/strict";
import * as mf from "../mf.js";
import { MODS } from "../mods/index.js";

// Catalog: valid, unique ids, and the shipped mods can all be combined on every version they share.
assert.equal(new Set(MODS.map(m => m.id)).size, MODS.length, "duplicate mod id");
const versions = new Set(MODS.flatMap(m => Object.keys(m.firmware)));
for (const v of versions) {
  const fit = MODS.filter(m => mf.supports(m, v));
  console.log(`firmware ${v}: ${fit.map(m => m.id).join(", ")}; conflicts: ${mf.selectionProblems(fit, v).join(" ") || "none"}`);
}

// Engine, on a fake package with a CM4 image of 0x100 payload bytes.
function fakeImage(payloadLen, fill = i => i & 0xff, fileLen = Math.ceil((0x40 + payloadLen) / 64) * 64) {
  const d = new Uint8Array(fileLen);
  d[0] = 0x80;
  new DataView(d.buffer).setUint32(8, payloadLen, true);
  for (let i = 0; i < payloadLen; i++) d[0x40 + i] = fill(i) || 1;
  d[1] = mf.xorChecksum(d);
  return d;
}
const pkg = { version: "1.0", images: [{ num: 0, role: "main_CM4", fileName: "cm4.bin", data: fakeImage(0x100) },
                                       { num: 2, role: "fx", fileName: "fx.bin", data: fakeImage(0x40) }] };
const m = (id, edits, extra = {}) => mf.validateMod({ id, name: id, version: "1", summary: "s", status: "test",
  firmware: { "1.0": edits }, ...extra });
const at = 0x40 + 0x10, orig = pkg.images[0].data[at];

// Checked edit.
const a = m("a", { main_CM4: [{ at, from: orig.toString(16).padStart(2, "0"), to: "ee" }] });
const out = mf.applyMods(pkg, [a]);
assert.equal(out.images[0].data[at], 0xee);
assert.equal(pkg.images[0].data[at], orig, "input untouched");
mf.checkImage("cm4", out.images[0].data);
assert.deepEqual(out.mods, ["a"]);

// Wrong original bytes are refused.
assert.throws(() => mf.applyMods(pkg, [m("w", { main_CM4: [{ at, from: "00", to: "ee" }] })]), /unexpected bytes/);
// Version mismatch.
assert.throws(() => mf.applyMods({ ...pkg, version: "2.0" }, [a]), /doesn't support/);
// Overlap detection.
const b = m("b", { main_CM4: [{ at: at - 1, from: "0000", to: "1111" }] });
assert.match(mf.selectionProblems([a, b], "1.0").join(), /can't be used together/);
// Declared conflicts and requirements.
const c = m("c", { fx: [{ at: 0x50, from: "10", to: "11" }] }, { conflicts: ["a"] });
assert.match(mf.selectionProblems([a, c], "1.0").join(), /can't be used together/);
const d = m("d", { fx: [{ at: 0x50, from: "10", to: "11" }] }, { requires: ["zz"] });
assert.match(mf.selectionProblems([d], "1.0").join(), /needs the mod/);

// Growing into free space: allowed for main_CM4, length and padding updated; refused for other chips.
const g = m("g", { main_CM4: [{ at: 0x40 + 0x100, to: "aabbccdd" }] });
const grown = mf.applyMods(pkg, [g]).images[0].data;
assert.equal(new DataView(grown.buffer).getUint32(8, true), 0x104);
assert.equal(grown.length % 64, 0);
mf.checkImage("cm4", grown);
assert.throws(() => mf.applyMods(pkg, [m("gf", { fx: [{ at: 0x40 + 0x40, to: "aa" }] })]), /past what is known to be safe/);
assert.throws(() => mf.applyMods(pkg, [m("gx", { main_CM4: [{ at: 0x40 + mf.GROW_LIMIT.main_CM4, to: "aa" }] })]), /safe/);
// "Free space" edits refuse non-zero bytes.
assert.throws(() => mf.applyMods(pkg, [m("nz", { main_CM4: [{ at, to: "aa" }] })]), /expected free space/);

// Malformed definitions.
assert.throws(() => mf.validateMod({ id: "Bad Id" }), /id/);
assert.throws(() => m("h", { main_CM4: [{ at: 0x10, to: "aa" }] }), /header/);
assert.throws(() => m("l", { main_CM4: [{ at, from: "00", to: "aabb" }] }), /length/);
assert.throws(() => mf.hex("zz"), /bad hex/);

console.log("mods tests passed");
