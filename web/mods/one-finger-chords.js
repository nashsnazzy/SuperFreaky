// One-finger chords: the lowest-octave F..B keys pick a chord quality for the MiniFreak's Chord mode.
// Working title: the mod has no final name yet. Rename freely via `name`; keep `id` stable, because
// it is what share links (#mods=...) refer to.
//
// The bytes below are our own Thumb-2 hook (mods/one-finger-chords/hook_5_0_1.s), never Arturia code,
// apart from the 4 original instruction bytes the mod checks before replacing them.
// Rebuild and check with: python scripts/build_chord_patch.py --check web/mods/one-finger-chords.js

const HOOK_ADDR = 0x081b9ce0;              // appended after the stock CM4 payload (flash sector 5)
const CM4_BASE = 0x08120000;               // CM4 payload load address
const at = addr => 0x40 + (addr - CM4_BASE); // file offset (64-byte header) of a CM4 address

const CHORD_HOOK_HEX =
  "8b788bb373b51a4b1b78012b2ad1194b1b6893f829300c7803eb4303a4eb8304353ce4b2062c1dd814a505eb84052e78b21e41f255535a4313210f4800687ef7a3f800242b195a7840f202135a4304f11601094800687ef797f80134731e9c42f0db73bdbde8734030b50446a6f748bae08f001020010010f4d71a0803040700030307000404070a0404070b0403070a0303060003050700";

export default {
  id: "one-finger-chords",
  name: "One-finger chords",
  workingTitle: true,
  version: "0.1.0",
  status: "experimental",
  category: "Keyboard",
  author: "SuperFreaky",
  summary: "Pick a chord type with one key in the lowest octave, then play it anywhere with one finger.",
  howTo: [
    "Turn on the MiniFreak's Chord mode.",
    "Tap a key from F to B in the lowest octave to pick the chord type: F major, F♯ minor, G 7, G♯ maj7, A min7, A♯ dim, B sus4. These keys make no sound.",
    "Play any other key: you hear that chord, built on the key you play.",
  ],
  notes: "Only the built-in keyboard is affected; MIDI notes coming in are untouched. With Chord mode off, every key plays normally. " +
    "The chord type keys follow the Octave buttons, so they are always the F to B of the lowest octave you can currently play.",
  source: "mods/one-finger-chords/",
  tested: ["Flashed and played on a MiniFreak, firmware 5.0.1.2787 (2026-12-07)."],
  firmware: {
    "5.0.1.2787": {
      main_CM4: [
        // Keyboard note entry 0x081601dc: push {r4,r5,lr}; mov r4,r0  ->  b.w hook
        { at: at(0x081601dc), from: "30b50446", to: "59f080bd" },
        // The hook itself, into the free space after the stock payload.
        { at: at(HOOK_ADDR), to: CHORD_HOOK_HEX },
      ],
    },
  },
};
