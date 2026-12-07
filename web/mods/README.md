# Writing a mod

A mod is one JavaScript file in this folder that exports plain data: what it
does, how to use it, and, for each firmware version it supports, the exact
bytes it changes. The loader (`../mf.js`) checks and applies it.
Mods never contain Arturia firmware: only your own code and the few original
bytes a mod checks before replacing them.

```js
export default {
  id: "my-mod",               // permanent: share links (#mods=...) use it. Lowercase, digits, dashes.
  name: "My mod",             // shown to users; rename any time
  workingTitle: true,         // optional: shows a "working title" badge
  version: "0.1.0",
  status: "experimental",     // "test" | "experimental" | "beta" | "stable"
  category: "Keyboard",
  author: "you",
  summary: "One or two sentences on what it does (shown on the card).",
  art: `<svg viewBox="0 0 200 110" ...>`,  // card drawing: line art, stroke="currentColor", accents var(--accent) / var(--blue)
  source: "https://github.com/...",     // "source ↗" link
  discussion: 3,                       // GitHub issue (label "mod") whose ❤️ reactions are the public love count
  tested: ["What was tested on hardware, and when."],  // empty = "Not yet tested on hardware"
  manual: [                            // the "manual" dialog; each section has text, steps or a table
    { title: "What it does", text: ["Paragraph.", "Paragraph."] },
    { title: "Playing", steps: ["Step one.", "Step two."] },
    { title: "Keys", table: { head: ["key", "does"], rows: [["F", "major"]] } },
  ],
  conflicts: ["other-mod-id"],         // optional
  requires: ["other-mod-id"],          // optional
  firmware: {
    "5.0.1.2787": {                    // the package's info.json version_number
      main_CM4: [                      // image role: main_CM4, main_CM7, fx, ui_screen, ui_matrix, ui_ribbon, ui_kbd
        { at: 0x40 + 0x401dc, from: "30b50446", to: "59f080bd" },  // replace checked bytes
        { at: 0x40 + 0x99ce0, to: "8b788bb3..." },                // write into free (all-zero) space
      ],
    },
  },
};
```

Then add it to `index.js`, and open an issue titled `Mod: <name>` with the label `mod` for its love count and feedback.

## Rules the loader enforces

- `at` is a **file** offset (the 64-byte image header included), so it must be at least `0x40`.
- With `from`, the bytes must match exactly or nothing is built. Without
  `from`, the target must be all zeros (free space).
- Free-space edits may extend an image past its stock end (the header length
  and 64-byte padding are updated), but only for chips listed in `GROW_LIMIT`
  in `mf.js`. Today that is `main_CM4`, up to payload `0xa0000` (the end of the
  flash sector the stock image already uses).
- Two mods that touch overlapping bytes can't be selected together. The page
  says so and refuses to build. This includes two mods that use the same free space, so
  for now give each mod's appended code its own address.
- Image checksums are recomputed automatically.

## Checking a mod

```sh
node web/test/mods.test.mjs                               # catalog + engine, no firmware needed (CI runs this)
node web/test/mf.test.mjs fw/minifreak__5_0_1.zip         # applies the shipped mods to your firmware
```

Code mods keep their assembly source in `mods/<id>/` at the repo root,
with a script that rebuilds the bytes and checks them against the mod file
(see `scripts/build_chord_patch.py`).
