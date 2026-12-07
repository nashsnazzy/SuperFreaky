# MiniFreak CM4 "one-finger chord" patch: engineering report (fw 5.0.1, CM4 image)

## 0. As implemented (supersedes §2 where they differ)

Source: `mods/one-finger-chords/hook_5_0_1.s`. Bytes: `scripts/build_chord_patch.py` (which asserts every branch target), then pasted into `web/mods/one-finger-chords.js` (mod `one-finger-chords`, working title). Confirmed working on hardware, 2026-12-07.

Findings that changed the design:

- **Hook site is the keyboard-only router entry `0x081601dc`, not `0x081602d4`.**
  - `0x081601dc(router, &{note, vel, isOn})` sets src = 0. It has exactly two callers, and both are keybed code:
    - `0x08134504`, the virtual key handler;
    - `0x08144ace`, the inlined copy of that handler.
  - MIDI-in arrives through `0x081602d4` with src = 1 and is never touched. That settles Open Q1, with no src gate needed.
- **Key → note** is `note = key + 12*octave + 48`:
  - key is 0..36;
  - octave is an s8 stored at `[[0x10000120]+0x29]`. setCtrl writes it there (idx 2), and the keybed reads it there. `[0x10000120]` is `0x10000198`, the same object as `[0x10011084+0x40]`.
  - The hook recovers the physical key as `(note - 48 - 12*octave) & 0xff`. So the selector keys stay put whatever the Octave setting (Open Q2).
- **Chord offsets exclude the root.**
  - The default preset table at `0x081af294` holds En 0, Length 5462 (3 notes), Strum 0, Vel>Notes 0, Offset[0] 1032 (+4), Offset[1] 1806 (+7). That is a major triad with an implicit root.
  - So a chord of n notes writes Length(n) and Offset[0..n-2]. §2.2's "Offset[0] = 0 = root" was wrong.
- **Chord on/off gate** reads the live chord struct mode byte `0x10008fe0` (= controller `0x10008de4` + `0x1f4` + 8):
  - 0 = off, 1 = on, 2 = learning;
  - En writes it via `0x08160028`.
  - The hook only acts on 1, so chord-learn keeps all keys.
- **Swallowing:** only selector **note-ons** are swallowed. Note-offs always pass, so no RAM state is needed (Open Q4 is moot). A note-off for a never-started note is a no-op, and a key held while Chord mode is toggled can't stick.
- **Encodings used:** Length = (n-2)*5461; Offset = semitones*258. Both decode exactly through `0x08160c82` and `0x08160c34`.
- **Image growth:**
  - 152 bytes of hook and table are appended at `0x081b9ce0`.
  - Header length `0x99ce0 → 0x99d78`.
  - The file is zero-padded to a 64-byte multiple, as stock is.
  - Everything stays below `0x081c0000` (sector 5).
- **Verified offline:** a unicorn emulation of the patched image, starting at `0x081601dc`, across all 37 keys and octaves −2, 0 and +2 with chord off, on and learning, shows:
  - only F..B note-ons with chord on are swallowed;
  - those keys produce the expected setCtrl calls;
  - every other event reaches `0x081601e0` with r0, r4 and the stack exactly as stock.
- **Not yet verified on hardware:**
  - that the bootloader accepts the longer length;
  - that calling setCtrl from the keybed path is safe in that context (stock chord-learn does the same from the UI path).

Scope: this report merges four investigations (params, noteon, integrity, plugin). I also ran 3 read-only checks with mfdis.py to settle two open points, tagged **[lead-verified]** below.

---

## 1. Established facts

### 1.1 Address table

| Item | Address / value | Confidence | Source / evidence |
|---|---|---|---|
| CM4 payload base / end | 0x08120000 / 0x081b9ce0 (header len @file+8 = 0x99ce0; 0x20 bytes of file padding follow) | high | context + integrity |
| .data LMA → VMA | 0x081b9694..0x081b9ce0 → 0x10000000..0x1000064c; .bss to 0x10013ef0; SP 0x10020000 | high | Reset_Handler 0x08123770 |
| `Preset::set(eCtrlParams,v)` | 0x08159960 (strh at preset+0x27e+2*idx, idx ≤ 0x35) | high | params |
| `Preset::get(eCtrlParams)` | 0x08159a1c | high | params |
| Live Preset object | 0x1000a7f8 (= manager 0x1000a648 + 0x1b0) | high | ctor 0x081455f8 |
| Raw Chord fields (int16) | En 0x1000aa9a, Length 0x1000aa9c, Strum 0x1000aa9e, Vel>Notes 0x1000aaa0, Offset[i] 0x1000aaa2+2i | high | params |
| Ctrl param indices | Octave 2, Scale 4, Root 5, Chord En 0x12, Length 0x13, Strum 0x14, Vel>Notes 0x15, Offset[i] 0x16+i | high | params + plugin XML ordinals 239+idx (indices 0..29 match) |
| Absolute param ID (mod/seq UI) | (group<<12)\|idx, Ctrl group 3 → 0x3012..0x301d | high | 0x0817421e.. |
| **Full setter (the call to use)** | `setCtrl(this=0x1000b55c, idx, int16 v)` = **0x08137e68** (vtable 0x081acee0 slot +8). Equivalent: 0x08138034 with this=0x1000a648 | high | params |
| Interface pointer constant | u32 @0x081ad7f4 = 0x1000b55c | high | params |
| Getter | 0x08133218 (vtable slot +0xc) → Preset::get | high | params |
| Stock chord-learn (template) | 0x08160ff0 | high | params |
| Chord controller param handler | 0x08160b84(ctrl, &{idx,val}); live chord struct at ctrl+0x1f4 (count byte +0xb, int8 offsets +0xc..+0x13) | high | params |
| Chord controller object | **[0x10000124] = 0x10008de4** (initial .data value) → chord struct ≈ **0x10008fd8** | medium **[lead-verified]**: .data init word at LMA 0x081b9694+0x124. A runtime reassignment is not excluded |
| UI handler / dirty flag | 0x08164d78 (UI obj [0x10000148] = 0x1000b9a8 initially); dirty = [[0x1000013c]+4] | medium (pointer values from .data init only) |
| Length encoding | v = ((n-2)*32767 + 3)/6; n=2..8 → 0, 5461, 10923, 16384, 21845, 27306, 32767 | high | 0x0816103c / 0x08160c82 |
| Offset encoding | v = (semi*32767 ± 63)/127, signed; e.g. 3→774, 4→1032, 7→1806, 10→2580, 11→2838, 12→3096 | high | 0x08161078 / 0x08160c34 |
| En encoding | 0x7fff = on; any nonzero value is treated as on | high | 0x08161108 |
| MIDI channel dispatcher | 0x08159494 (obj 0x1000a524); note-on/off delegate (ctx, isOn, note, vel, [sp]=src=1) | high | noteon + plugin agree |
| MIDI-in channel filter | 0x08158b9c / 0x08158be0 (channel at obj+0x1b8) | high | plugin |
| Note delegate thunk | 0x08133038: `b.w 0x081602d4` | high **[lead-verified]** |
| **Note router** | **0x081602d4**, ctx **0x10008bb4**; event record at ctx+0x20 {isOn,note,vel,0,u16 0,src@+0x26}; listeners at ctx+4/+8/+0xC call vt[0](l,&evt); consume flag ctx+0x25 is checked after the first listener | high for the prologue and layout **[lead-verified]**; medium for routing semantics |
| Router listener wiring | in 0x08147f28 at 0x08148146..0x081481c2: `bl 0x081601ac(0x10008bb4)` (ctor), then three or four `router->vt[1](router, delegate, kind)` registrations. One delegate record (0x100017f0) carries ptr 0x10008de4 (the chord controller) with kind 2 | medium **[lead-verified]**. The exact meaning of vt[1]/kind is not decoded |
| UI-MCU frame parsers | 0x08131c68 (→0x0813d9f0) and 0x08135900 (→0x08134db8); frame = 0xAA + 6 bytes + sum | high (framing); keybed link not identified |
| Integrity on device | none: no CRC/HASH/FLASH-ctrl refs in CM4; CM7 only sets FLASH_ACR latency; nobody reads the header | high |
| Only CRC in CM4 | littlefs nibble table 0x081aecd4 (external QSPI preset FS) | high |
| Free flash | 0x081b9ce0..0x081fffff unreferenced. **0x081b9ce0..0x081bffff (0x6320 B ≈ 25 KiB) lies in sector 5, which the stock image already occupies** | medium (bootloader use of sectors 6–7 unknown) |
| Code caves inside image | none usable | medium |
| Bootloader | probably 0x08100000..0x0811ffff, not in the package | low |

### 1.2 Contradictions and how I resolved them

1. **Where chord expansion runs.** params says CM4 (medium); noteon could not find the loop. **Unresolved.** The patch does not depend on it, because we only write params through the stock setter and let the stock engine expand.
2. **Chord controller object address** (params left it as `[0x10000100+0x24]`). Resolved from the .data initializer: 0x10000124 → **0x10008de4**. The router-wiring code at 0x0814819e also uses 0x10008de4, which ties the note router (0x10008bb4) and the chord controller together. 0x10008de4 − 0x10008bb4 = 0x230, and 0x08148154/0x0814816c subtract 0x240/0x230 from 0x10009024, which suggests one composite keyboard object. Medium confidence.
3. **Offset normalisation.** The plugin infers value/127 from its XML defaults (4/127, 7/127). The firmware stores int16 = semi*32767/127. These are the same scaling in different units, so there is no conflict. **The firmware encoding is authoritative** (read directly from 0x08161078).
4. **Name table past index 29.** The XML has ctrDummy1..4; the firmware has MxCtrl entries. The firmware is newer, so trust the firmware. This does not affect chord indices.
5. **MIDI dispatcher description.** noteon and plugin agree on 0x08159494 and its slot layout; plugin adds the caller filters. No conflict.

---

## 2. Patch design

### 2.1 Hook point
**Primary: entry of the note router 0x081602d4.** It is the single choke point for MIDI-in note on/off. It is **not yet proven that keybed notes pass through it** (see Open Q1). If they do, the stack byte `src` tells keybed and MIDI apart. If they do not, the same hook design moves to the keybed equivalent once that is found.

Original bytes at the hook:
```
081602d4: push {r4,r5,lr}      ; 2 bytes
081602d6: mov  r4,r0           ; 2 bytes
081602d8: sub  sp,#0xc         ; (resume point)
```
Overwrite 0x081602d4..0x081602d7 (4 bytes) with `b.w HOOK`, where HOOK = 0x081b9ce0. That is in range for b.w (±16 MiB), and neither relocated instruction is PC-relative, so relocating them is trivial.

### 2.2 Injected code (Thumb-2, placed at 0x081b9ce0, inside sector 5)
On entry: r0 = router ctx (0x10008bb4), r1 = isOn, r2 = note, r3 = vel, [sp] = src (byte), lr = the router caller's return address.

```
HOOK:
  push  {r0-r7, lr}                 ; 9 words; src now at [sp,#36]
  ; gate 1: chord mode on?  (raw read is OK for *reading*)
  ldr   r4, =0x1000aa9a
  ldrsh r4, [r4]
  cbz   r4, passthru
  ; gate 2: source is keybed
  ldrb  r5, [sp, #36]
  cmp   r5, #KEYBED_SRC             ; TBD (Open Q1); MIDI = 1
  bne   passthru
  ; gate 3: note in selector zone of the LOWEST physical octave
  ;   lowNote = KBD_BASE + 12*Octave  (Octave = Ctrl idx 2, read raw from
  ;   0x1000a7f8+0x27e+4 = 0x1000aa82 and decode; KBD_BASE TBD, Open Q2)
  ;   k = note - (lowNote + 5)      ; F=0 .. B=6
  cmp   k, #6 ; bhi passthru
  ldr   r6, =SWALLOW_MASK           ; 1 byte in free RAM (Open Q4)
  cbz   r1(isOn), noteoff
noteon:
  ldrb  r7,[r6]; orr r7, r7, (1<<k); strb r7,[r6]   ; key-indexed, survives octave changes
  ; apply chord quality k (precomputed, encoded table)
  ldr   r5, =CHORD_TABLE + k*18      ; {u16 nLenEnc, u8 n, pad, int16 off[7]}
  ; Length first (stock order: 0x08160ff0 writes Length at 0x0816103c, then Offsets, then En)
  ldr   r0,=0x081ad7f4; ldr r0,[r0]   ; this = 0x1000b55c
  movs  r1,#0x13; ldrsh r2,[r5,#0]; bl 0x08137e68
  for i in 0..n-1:  (Offset[0] = 0 = root)
      ldr r0,=0x081ad7f4; ldr r0,[r0]
      adds r1,i,#0x16 ; ldrsh r2,[r5,#4+2*i] ; bl 0x08137e68
  ; (En is already nonzero, so no need to re-set 0x12)
  pop   {r0-r7, pc}                 ; swallowed: return to the router's caller
noteoff:
  ldrb  r7,[r6]; tst r7,(1<<k); beq passthru
  bic   r7,(1<<k); strb r7,[r6]
  pop   {r0-r7, pc}                 ; swallow the matching note-off
passthru:
  pop   {r0-r7, lr}
  push  {r4,r5,lr}                  ; relocated
  mov   r4, r0                      ; relocated
  b.w   0x081602d8
```
Notes:
- **Note-off pairing.** Note-off is the same call with isOn=0 and the same note (noteon agent). A per-key mask means a note-off is swallowed only if its note-on was. To make the mask robust against an Octave change between on and off, key it on the absolute note (a 128-bit bitmap, 16 bytes) instead of k. That is the recommended choice.
- **Why setCtrl and not raw RAM.** 0x08137e68 does Preset::set, then UI 0x08164d78, the dirty flag, MIDI echo, and 0x08160b84, which rebuilds the live chord struct at 0x10008de4+0x1f4. Writing 0x1000aa9a.. directly would leave the engine and UI stale (params, high).
- **Alternative direct write** (only if setCtrl is unsafe in the router's context): call 0x08160b84 yourself with the controller [0x10000124] and a stack msg {u16 idx, i16 val} after Preset::set. That skips the UI and dirty flag. Not recommended.
- **Unused Offset slots.** Leave them as they are; Length bounds which slots are used. You can optionally write 0 to Offset[n..7] for a clean preset.
- **Chord-quality table.** Place it right after the code, 2-aligned, still below 0x081c0000. Generate the encoded values in Python (in chordstep) using the formulas in §1.1. Never divide in Thumb. Suggested defaults:
  - F = maj (0,4,7)
  - F# = min (0,3,7)
  - G = 7 (0,4,7,10)
  - G# = maj7 (0,4,7,11)
  - A = min7 (0,3,7,10)
  - A# = dim (0,3,6)
  - B = sus4 (0,5,7)

  Encoded examples: Length n=3 → 5461, n=4 → 10923; offsets 3→774, 4→1032, 6→1548, 7→1806, 10→2580, 11→2838.

### 2.3 Repacking
1. Start from a scratch copy of the original .bin. Patch the 4 bytes at 0x081602d4, then **append** the hook and table at file offset 0x40 + (0x081b9ce0 − 0x08120000) = 0x40 + 0x99ce0. They overwrite the existing 0x20 zero padding first, then extend the file.
2. **Increase the header length field (@file+8)** to cover the appended bytes. Otherwise the updater will not program them (integrity agent).
3. Recompute header byte1 (XOR of the payload) with `python -m superfreaky repack`. **Check that repack also updates the length field**; if it does not, extend it.
4. Keep every appended byte below 0x081c0000, so no new flash sector is needed.

---

## 3. Safety gates before flashing

| Gate | Status |
|---|---|
| On-device integrity checks (CRC/HASH/self-checksum) | **None found** in CM4 or CM7 (high). Only the updater/bootloader validates (header XOR; anything else unknown). |
| Header validation | XOR byte1 + length @+8 are checked by the host updater/bootloader (not in the package). A signature check by the updater is **not ruled out**. |
| Free space | 0x081b9ce0..0x081bffff (≈25 KiB, sector 5) is unreferenced and needs no extra sector erase. Sectors 6–7 are also unreferenced, but possible bootloader use is unknown, so avoid them. |
| RAM for the swallow mask | **Not confirmed.** See Open Q4. Do not flash the hook until it is resolved. |
| Recovery | Shift+Oct- bootloader/updater mode. Keep the untouched `fw/minifreak_5_0_1/` package and reflash the stock CM4 image if needed. Never modify the original files; work on scratch copies. |

**Staged test plan (each step must pass before the next):**
1. **Toolchain round-trip:** unpack, then repack with no changes, and diff byte-for-byte against the original (XOR and length must match).
2. **1-byte visible change:** change one character of a UI string that appears on screen (pick one with `cstr` from the 0x081b.... string area, same length, ASCII). Flash it and confirm the updater accepts it and the device shows the change. Then reflash the stock image to prove recovery works.
3. **Length-extension test:** append 16 bytes (e.g. `0xBF00` NOPs) after 0x081b9ce0, bump the header length, and repack. Confirm the updater accepts a payload longer than 0x99ce0.
4. **Identity hook:** `b.w` at 0x081602d4 to a trampoline containing only `push {r4,r5,lr}; mov r4,r0; b.w 0x081602d8`. Confirm MIDI-in and keybed notes still behave normally.
5. **Full patch.**

---

## 4. Open questions / next steps (priority order)

1. **Do keybed notes go through 0x081602d4, and with what `src`?** Disassemble the router-registration method (router vtable: read `[0x10008bb4]` after ctor 0x081601ac and decode vt[1]) and the delegate records at 0x100017ac/0x100017b8/0x100017cc/0x100017d8/0x100017e4/0x100017f0 set in 0x08147f28. Find all other callers of 0x081602d4 or 0x08133038 (`xref` on 0x08133039 returns only the MIDI ctor at 0x0814788a/0x081478a8, so the keybed must arrive via another thunk or a sibling router). Candidate: UI-link B listener 0x10007d3c (type 0xD) and UI-link A type 7 (0x081452a1, event code 0xB3); check whether either reaches 0x081602d4 or a sibling with src ≠ 1.
2. **Physical key → MIDI note mapping and the Octave application** (KBD_BASE). Search for uses of Ctrl idx 2 (Octave) in the keybed path; 0x08137e68 also writes Octave to [[0x10000120]+0x29] = [0x10000198+0x29], so xref that field. Expect base 48 for a 37-key bed at octave 0. Alternative: gate on the physical key index before octave is applied, which is cleaner.
3. **Execution context of the router vs setCtrl.** The stock caller 0x08160ff0 runs from the keyboard/UI path. Confirm that 0x08159494's callers (0x08158b9c/0x08158be0) and the keybed path run in the main loop or task, not in an ISR. If either runs in an ISR, defer: set a pending-chord byte in the hook and apply it from a main-loop hook.
4. **Free RAM for the mask (1–16 bytes).** Locate the heap start or `_sbrk` (end of .bss is 0x10013ef0; is 0x10013ef0..0x10020000 heap plus stack?) or the unused bytes in the router object (ctx+0x2a..?). Alternative: use ctx+0x23/+0x24, which the router zeroes per event, so they are unsuitable. The safest choice is a padding byte proven unused inside a static object.
5. **Consume flag ctx+0x25.** It is zeroed per event (`strh r1,[r4,#0x24]` at 0x081602f8). Find who sets it; it may be a cleaner swallow mechanism inside a listener.
6. **Chord expansion loop location** (CM4 vs CM7). Find the reader of controller+0x1f4+0xb/+0xc, i.e. callers of 0x0816006c/0x08160070. This is not required for the patch but confirms that the engine applies new offsets to the next note-on immediately.
7. **Does setCtrl's MIDI echo cause loops** when MIDI param-out is enabled? Check the [0x10000058] callback path; this matters mainly when a DAW echoes messages back.
8. **Updater behaviour:** accepts a longer length? Any signature check? Answered empirically by test steps 2–3.
9. **Chord Offset UI clamp** (range narrower than ±127?). Irrelevant for normal chord voicings within ±24.

---

## 5. No-firmware prototype over MIDI?

- **Setting Chord Offset/Length over plain MIDI: no.** Chord params have no CC (the CC table at 0x081ad6d4 covers only synth/knob params), they are not `realtimemidi` in the plugin, and no NRPN-receive parser was found (medium).
- **Over USB "Collage" (protobuf `DataParameterSetRequest` over the vendor bulk interface, as MiniFreak V uses): yes in principle.** It needs the DataParameterId numbering for the Ctrl group (unknown) and possibly a security handshake. That is a USB-capture or reverse-engineering project of its own.
- **Practical UX prototype without either:** set Local Control Off (a global setting) and run a small host script. It treats lowest-octave F..B keys from the MiniFreak's MIDI out as chord selectors and sends root plus chord notes back to the MiniFreak's MIDI in, swallowing selector note-offs. This proves the playing feel today, but it bypasses the stock chord engine (Strum and Vel>Notes are not used).

Paths referenced:
- Helper: a capstone-based Thumb disassembly script (local, not committed)
- Target image: fw/minifreak_5_0_1/minifreak_main_CM4__fw5_0_1_2787__2026_09_29.bin (not modified)
