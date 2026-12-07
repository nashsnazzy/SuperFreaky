# MiniFreak firmware — reverse-engineering notes

Target: **MiniFreak firmware 5.0.1.2787** (package `minifreak__5_0_1.zip`,
dated 2026-09-29, zip MD5 `e80cc48b96a2a9c91a6598a285e9e979`). The firmware is
not stored on disk by MiniFreak V; the plugin's updater downloads it on demand.
Keep your copy in `fw/minifreak_5_0_1/` (gitignored).

## Package layout

`info.json`:

```json
{ "version_number": "5.0.1.2787", "date": "2026_09_29",
  "vendorid": "0x1C75", "method": "dfu", "productid": "0x0602",
  "images": [ {"image_num": 0, "file_name": "minifreak_main_CM4__..."}, ... ] }
```

Unlike Arturia's KeyStep MK2 packages, `productid` is package-level and there are **seven
images**, one per programmable chip:

| # | file prefix | target (inferred) | payload | initial SP | reset | load addr |
|--:|---|---|--:|---|---|---|
| 0 | `main_CM4` | main MCU, Cortex-M4 core | 629,984 | `0x10020000` | `0x08123771` | `0x08120000` (bank 2 + 128 KiB) |
| 1 | `main_CM7` | main MCU, Cortex-M7 core | 527,688 | `0x20020000` | `0x08007f51` | `0x08000000` |
| 2 | `fx` | FX processor | 122,592 | `0x24080000` | `0x08001905` | `0x08000000` |
| 3 | `ui_screen` | panel MCU | 165,640 | `0x20009000` | `0x080016f5` | `0x08000000` |
| 4 | `ui_matrix` | panel MCU | 68,364 | `0x20009000` | `0x08000e31` | `0x08000000` |
| 5 | `ui_ribbon` | panel MCU | 67,408 | `0x20009000` | `0x08000ec9` | `0x08000000` |
| 6 | `ui_kbd` | panel MCU | 41,264 | `0x20009000` | `0x08000c85` | `0x08000000` |

### CPU identification (from vector tables only — not yet confirmed)

- **Main MCU = dual-core STM32H7** (H745/H747/H755 class). CM7 stack in DTCM
  (`0x2002_0000` = 128 KiB), CM4 stack at `0x1002_0000` (the CM4's D2-SRAM
  alias) and CM4 code in flash bank 2 (linked at `0x0812_0000`; bank 2 starts at `0x0810_0000`) — the standard H7
  dual-core split.
- **FX = STM32H7 (single Cortex-M7)**: stack at the top of 512 KiB AXI SRAM
  (`0x2408_0000`).
- **UI MCUs**: 36 KiB SRAM (`0x2000_9000`), code at `0x0800_0000`, small
  images. Consistent with an STM32G0 (e.g. G071/G0B0) or similar; needs a
  disassembly of the init code / peripheral bases to pin down.

None of the images are encrypted (plain vector tables, ASCII strings, entropy
~6.4–7.4 bits/byte).

## Image format (64-byte header + raw payload)

Verified on all seven images:

| offset | size | field |
|---:|---:|---|
| `0x00` | u8 | magic `0x80` |
| `0x01` | u8 | **checksum = XOR of every payload byte** |
| `0x02` | 6 | zero |
| `0x08` | u32 LE | payload length |
| `0x0C` | 52 | zero |
| `0x40` | — | raw Cortex-M flash image |

`main_CM4` and `main_CM7` have 32 / 24 bytes of zero padding past the declared
length; zero bytes don't change the XOR.

`python -m superfreaky extract` → patch → `minifreak repack`
reproduces the original files byte-for-byte when the payload is unchanged.

## Update path & recovery (from external research, Dec 2026)

- Arturia distributes the package as a `.mnf` file: a zip with uncompressed
  ("Stored") entries containing `info.json` + the seven `.bin`s. Only MiniFreak V
  installs it; its **FW Update → "Update from file"** option also reinstalls or
  downgrades, which is the route for a patched package.
- Transport (per [arti5an/minifreak-tools](https://github.com/arti5an/minifreak-tools),
  a single community USB capture, unconfirmed): plain USB DFU 1.1, alt 0, with
  class requests `0xF2` (reboot to bootloader), `0xF4` (select image,
  `wValue` = image index 0–6, sent in ascending order) and `0xF3` (finish). In
  update mode the device enumerates as "Firmware Updater", VID `0x1C75` /
  PID `0x0602`. DFU_UPLOAD returns only 3 bytes, so flash **cannot be read back**.
- That source says the images have **no per-image header**. The `.bin` files
  definitely do (see above), so most likely MiniFreak V checks the XOR byte and
  strips the 64-byte header before sending. If so, the XOR byte is only checked
  on the host side. Not yet confirmed.
- **Recovery mode: hold Shift + Oct− while powering on.** Several forum users
  recovered units after failed updates by entering this mode and re-running the
  MiniFreak V updater. This is anecdotal: one user's unit didn't respond, and
  nobody knows whether a failed FX/UI flash can be recovered the same way.
- Related prior art: SuperFreaker (custom MicroFreak firmware, Oct 2026) is a
  browser patcher applied to the user's own official image and flashed with the
  stock updater. That suggests Arturia's MicroFreak path has no signature
  check. It says nothing about the MiniFreak.

## Entering boot (DFU) mode

### From software: USB request `0xF2` (verified in CM4 disassembly)

1. Host sends a **class request, `bmRequestType 0x21`, `bRequest 0xF2`**
   (`wValue 0`; the community capture used `wIndex 1`, the interface number).
   The CM4 USB setup handler `0x081a68f4` checks `(bmRequestType & 0x60) == 0x20`
   and `bRequest == 0xF2` (at `0x081a6904`), then sets the byte flag
   `0x10012808 = 1` (at `0x081a6972`). `bRequest 0xF0/0xF1/0xF3/0xF4/0xF5` are
   ACKed and ignored in app mode; everything else is stalled.
2. A scheduler task (`0x081337d8`, registered every 500 ms from init
   `0x0814286c` at `0x08142c7e`) polls the flag via `0x081a6a34`, waits 500 ms,
   clears it, then:
3. writes **`0x00005A02` to `0x3800FFFC`** (last word of D3 SRAM4, which
   survives a software reset) and calls `NVIC_SystemReset` (AIRCR =
   `0x05FA0004`).
4. The bootloader (not in the package) sees `0x5A02` and stays in DFU. The
   device re-enumerates as "Firmware Updater" (VID `0x1C75`, PID `0x0602`
   per the community capture).

Boot handshake: the app's init (`0x08142974`) reads `0x3800FFFC`. If it is not
`0x5Axx` it writes `0x5A01` ("app booted"). If it is still `0x5A02` (the
bootloader didn't consume the request), it overwrites it with `0x5A01`. Other
`0x5Axx` values are left alone, probably bootloader status codes. Only CM4
touches this word; the CM7, FX and UI images never do.

So a web flasher can put a running MiniFreak into DFU mode itself, the same
way MiniFreak V does.

### From the panel: Shift + Oct− at power-on (needs a hardware test)

Arturia support and forum users report that holding **Shift + Oct−** while
powering on enters the bootloader. Nothing in the seven application images
writes the boot magic for this, so the combo must be handled by the
**bootloader itself** (factory-installed, not in the update package; probably
`0x08100000`–`0x0811FFFF`). It can't be confirmed statically. Test it: hold
the combo at power-on with USB connected, then check whether the Mac sees
"Firmware Updater" (`system_profiler SPUSBDataType | grep -A8 -i "firmware updater"`).

**Confirmed on hardware (2026-12-06):** Shift + Oct− at power-on leaves the
screen showing "MiniFreak", and the Mac enumerates **"Firmware Updater"
(Arturia), VID `0x1C75`, PID `0x0602`**, USB full speed, `bMaxPacketSize0` 64,
one configuration with two interfaces:

| if | class / sub / proto | name | endpoints | likely role |
|---:|---|---|---:|---|
| 0 | `0xFF` / 0 / 0 (vendor) | – | 2 | Arturia command channel |
| 1 | `0xFE` / 1 / 2 (DFU, DFU mode) | "DFU Interface" | 0 | firmware download |

MiniFreak V and ArturiaSoftwareCenterAgent attach user clients to both
interfaces, so a WebUSB flasher needs them quit first. (The DFU functional
descriptor, wTransferSize etc., still needs reading with libusb.)

This is the recovery path if a patched CM4 image doesn't boot: the software
`0xF2` path lives in CM4, so a broken CM4 can't enter DFU that way.

## Flashing without Arturia software (`python -m superfreaky flash`)

MiniFreak V's GUI only offers **Download & Install latest**. That downloads
`~/Downloads/minifreak__X_Y_Z.zip`, unpacks it next to the zip and flashes the
folder. Its "Update from file" path exists only behind a hidden
remote-control interface, so SuperFreaky ships its own flasher instead
(`superfreaky/mfdfu.py`, using pyusb + libusb).

Protocol source: arti5an/minifreak-tools `docs/protocol.md`, a passive usbmon
capture of a stock update. It is consistent with our CM4 disassembly of the
`0xF2` handler.

| step | request |
|---|---|
| reboot running unit into bootloader | `0x21 0xF2 wValue=0 wIndex=1` |
| per image `n` = 0..6 | `0x21 0xF4 wValue=n` (select image) |
| | `DFU_DNLOAD` block `b` = 64 bytes of the **whole `.bin` file, header included**, then `DFU_GETSTATUS` ×2 |
| | zero-length `DFU_DNLOAD` (block = nblocks), then `DFU_GETSTATUS` |
| finalise | `0x21 0xF3`; device reboots |

`wIndex` is 0 for everything except `0xF2`. The DFU functional descriptor reports
`wTransferSize` 64 and DFU 1.1 (not DfuSe). For 5.0.1 our plan totals 25,370 data
blocks, exactly the number in the capture, which confirms that headers are sent.
A full flash takes about 8 minutes.

Before flashing, quit **MiniFreak V** and **Arturia Software Center**: they keep
the USB interface open. The tool refuses to run while they are up, unless you
pass `--force`.

```sh
brew install libusb && .venv/bin/pip install pyusb
python -m superfreaky detect                        # read-only
python -m superfreaky flash fw/minifreak__5_0_1.zip --dry-run
python -m superfreaky flash fw/minifreak__5_0_1.zip  # stock / recovery
```

Not yet established: partial (single-image) updates, and error handling after a
failed block. The flasher always sends all 7 images, like the stock updater.

## Web mod loader (`web/`, deployed to GitHub Pages)

`web/index.html` + `web/mf.js` + `web/mods/` is a static WebUSB mod loader (Chrome/Edge desktop),
published by `.github/workflows/pages.yml` (Settings → Pages → Source: GitHub
Actions). Test with `node web/test/mods.test.mjs` (no firmware needed) and `node web/test/mf.test.mjs fw/minifreak__5_0_1.zip`;
run it locally with `python3 -m http.server -d web` (localhost counts as a
secure context for WebUSB). Design:

1. Loads the user's own package `.zip`, verifies every image (header XOR,
   length) and applies the chosen mods client-side (`web/mods/`) (nothing uploaded, nothing hosted).
2. Sends `0xF2` (above) to reboot a running unit into DFU, or asks the user to
   use Shift + Oct−.
3. Flashes images over the community-described protocol: DFU 1.1, alt 0,
   `0xF4` select image (`wValue` = index 0–6, ascending), `DFU_DNLOAD` blocks
   with `GETSTATUS` polling, `0xF3` finish.

`superfreaky/mfdfu.py` keeps the protocol behind a two-method `Transport`, so it
ports directly to `USBDevice.controlTransferOut/In`. On Windows the DFU
interface needs a WinUSB driver before WebUSB can claim it; macOS needs none.

## Chord mode (CM4 image)

All UI/menu/keyboard logic is on the **CM4 core**; the CM7, FX and UI images
contain no chord/keyboard strings (CM7 is presumably the voice engine).

- The **"Chords" oscillator type** (`Oct 5 sus4 m m7 m9 m11 69 M9 M7 M`,
  name table at `0x081b4000`) is a sound engine, not the play mode. Ignore it.
- The **Chord play mode** is a parameter block (name table around
  `0x081b29a8`): `Scale`, `Root`, 12× `User Scale Note`, then
  **`Chord En`, `Chord Length`, `Chord Strum`, `Chord Vel>Notes`,
  8× `Chord Offset`**. A chord is stored as up to 8 semitone offsets plus a
  length. With Chord En on, every key plays the stored chord transposed.

### Patch plan

**Detailed design with addresses, hook code and a staged test plan:
[MINIFREAK_CM4_PATCH_DESIGN.md](MINIFREAK_CM4_PATCH_DESIGN.md)** (CM4
disassembly, Dec 2026). Key results: chord setter `0x08137e68`, note router
`0x081602d4`, no on-device integrity checks found, ~25 KiB free flash at
`0x081b9ce0`.


Reuse Arturia's chord engine instead of writing one:

1. Find the keyboard note-on path on CM4 (key event → voice allocation / chord
   expansion) and the RAM location of the Chord Offset/Length parameters.
2. Hook note-on: if Chord En is set and the key is F–B of the lowest octave,
   copy a preset quality (major, minor, 7th, …) into Chord Offset[0..7] and
   Chord Length, then swallow the note. All other keys fall through to the
   stock chord engine.
3. Put the hook and the quality table in free flash after the CM4 payload
   (the image ends at `0x081b9ce0`), repack, and flash with "Update from file".

### Follow-up: make the Chords oscillator follow a key and mode

Today the "Chords" oscillator plays one fixed chord type per preset (`Oct`,
`5`, `sus4`, `m`, `m7`, `m9`, `m11`, `69`, `M9`, `M7`, `M`), shifted in parallel
by whatever key is played. Goal: when a key and mode are set (the existing
`Scale`/`Root` settings, or the global scale), each note gets the chord
quality that fits its scale degree, e.g. in C major, D → m7 and G → M7/dom.

Things to find out first:

- Where the Chords engine runs. It is probably the CM7 voice engine, since
  CM7 has no UI strings, while Scale/Root/menus are on CM4.
- Whether the chord type is passed per voice (patch on CM4: work out the
  degree → quality at note-on and send it with the note) or only per preset
  (needs a CM7 patch, or a per-note parameter override).
- How Scale/Root are stored, and how "User" scales should map to qualities
  (stacking thirds within the scale is the natural rule).

## Open questions

1. **On-device verification.** Check whether the bootloader or application
   runs its own CRC (e.g. the STM32 CRC peripheral at `0x58024C00` on H7, or a
   self-check over flash) before flashing anything modified. Whether
   MiniFreak V strips the header (see above) also matters here.
2. **Parameter IDs.** The name table's true start isn't confirmed (no direct
   references to it yet), so the absolute IDs of the chord parameters need
   confirming from code.
3. **Free flash.** Confirm the space after the CM4 image is erased and unused
   (CM4 bank-2 layout, any settings/preset storage sectors).
4. **Exact part numbers**, ideally from a teardown photo of the chip markings.

## Ghidra setup

Extract a payload (`python -m superfreaky extract <bin>`) and import
it as raw binary, language **ARM Cortex little-endian** (v7-M/v7E-M for the
H7 cores), base address from the table above. Use the ST STM32H745/H755 SVD
for peripheral labels.
