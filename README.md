# SuperFreaky

A mod loader for the **Arturia MiniFreak**. Choose the mods you want, load the
firmware you downloaded from Arturia, and flash the result over USB from your
browser. You don't need Arturia's software.

**Open the loader: https://nashsnazzy.github.io/SuperFreaky/** (Chrome or Edge on a desktop computer)

Each mod has a card with what it does, an **add** button, a **love** heart (public count = ❤️ reactions on the mod's
[issue](https://github.com/nashsnazzy/SuperFreaky/issues?q=label%3Amod)) and a **manual**.

Everything runs in the page. Your firmware is never uploaded, and this
project doesn't host or redistribute Arturia firmware. Mods carry only their own
code, plus the few original bytes each one checks before changing them.

> Unofficial and at your own risk. Not affiliated with Arturia. If a modded
> firmware won't start, hold **Shift + Oct−** while switching the MiniFreak on
> and flash the unmodified package (choose no mods).

## Mods

| mod | status | what it does |
|---|---|---|
| One-finger chords *(working title)* | experimental, works on hardware | With Chord mode on, the lowest-octave F–B keys pick the chord type (maj, min, 7, maj7, min7, dim, sus4); every other key plays that chord. |
| Flash test: "Controlz" | test | Renames one Utility menu entry, to check that modded firmware flashes and boots. |

All mods currently target firmware **5.0.1.2787**.

## How it works

- `web/index.html`: the loader page (mod picker, firmware check, WebUSB flashing, USB access diagnostics).
- `web/mf.js`: zip and package handling, the mod engine (checked byte edits,
  overlap and conflict detection, image growth, checksums) and the DFU protocol.
- `web/mods/`: one file per mod, and [how to write one](web/mods/README.md).
- `mods/<id>/`: source for code mods (Thumb-2 assembly).
- `superfreaky/`: Python command line, the same flasher over libusb
  (`python -m superfreaky flash package.zip`), plus inspect/extract/repack tools.
- `docs/`: reverse-engineering notes ([package format and protocol](docs/MINIFREAK.md),
  [chord hook design](docs/MINIFREAK_CM4_PATCH_DESIGN.md)).

## Development

```sh
node web/test/mods.test.mjs                         # no firmware needed
node web/test/mf.test.mjs fw/minifreak__5_0_1.zip   # with your own firmware copy (see fw/README.md)
python3 -m http.server -d web                       # localhost counts as secure for WebUSB
python scripts/build_chord_patch.py --check web/mods/one-finger-chords.js   # needs llvm-mc + capstone
```

Forked from the MiniFreak work in [ChordStep](https://github.com/nashsnazzy/ChordStep).
The mod-loader idea is inspired by [open-field](https://github.com/LaP0573/open-field) for the OP-1 Field.
The flashing protocol is as documented by [minifreak-tools](https://github.com/arti5an/minifreak-tools).
