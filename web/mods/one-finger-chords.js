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

// Line art: a short keyboard with one chord-type key pressed, turning into a stacked chord.
const ART = `<svg viewBox="0 0 200 110" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="14" y="44" width="172" height="58" rx="3"/>
  ${Array.from({ length: 10 }, (_, i) => `<line x1="${(14 + (i + 1) * 172 / 11).toFixed(1)}" y1="44" x2="${(14 + (i + 1) * 172 / 11).toFixed(1)}" y2="102"/>`).join("")}
  ${[1, 2, 4, 5, 6, 8, 9].map(i => `<rect x="${(14 + i * 172 / 11 - 5).toFixed(1)}" y="44" width="10" height="34" fill="currentColor"/>`).join("")}
  <rect x="${(14 + 3 * 172 / 11 + 2).toFixed(1)}" y="80" width="${(172 / 11 - 4).toFixed(1)}" height="19" fill="var(--accent)" stroke="none"/>
  <path d="M${(14 + 3.5 * 172 / 11).toFixed(1)} 12v22m-6-6l6 6 6-6" stroke="var(--accent)"/>
  <path d="M84 22h34m-7-7l7 7-7 7"/>
  <circle cx="138" cy="30" r="6" fill="var(--blue)" stroke="none"/>
  <circle cx="158" cy="20" r="6" fill="var(--blue)" stroke="none"/>
  <circle cx="178" cy="10" r="6" fill="var(--blue)" stroke="none"/>
  <path d="M132 36l52-30" stroke-dasharray="2 5"/>
</svg>`;

export default {
  id: "one-finger-chords",
  name: "One-finger chords",
  workingTitle: true,
  version: "0.1.0",
  status: "experimental",
  category: "Keyboard",
  author: "SuperFreaky",
  summary: "Tap a key in the lowest octave to pick a chord type, then play full chords anywhere with one finger.",
  art: ART,
  source: "https://github.com/nashsnazzy/SuperFreaky/tree/main/mods/one-finger-chords",
  discussion: 1,
  tested: ["Flashed and played on a MiniFreak, firmware 5.0.1.2787 (2026-12-07)."],
  manual: [
    { title: "What it does", text: [
      "The MiniFreak's Chord mode plays a stored chord shape from every key. This mod lets you change that shape as you play: " +
      "the seven keys from F to B in the lowest octave become chord-type buttons, and every other key plays the chord you picked.",
    ] },
    { title: "Playing", steps: [
      "Turn on Chord mode on the MiniFreak.",
      "Tap one of the keys F to B in the lowest octave. It makes no sound; it sets the chord type.",
      "Play any key from C upwards: you hear the chosen chord, built on that key.",
      "Tap another chord-type key whenever you like to switch.",
    ] },
    { title: "Chord keys", table: {
      head: ["key", "chord", "notes (played on C)"],
      rows: [
        ["F", "major", "C E G"], ["F♯", "minor", "C E♭ G"], ["G", "dominant 7", "C E G B♭"], ["G♯", "major 7", "C E G B"],
        ["A", "minor 7", "C E♭ G B♭"], ["A♯", "diminished", "C E♭ G♭"], ["B", "sus4", "C F G"],
      ],
    } },
    { title: "Good to know", text: [
      "The chord-type keys follow the Octave buttons: they are always the F to B of the lowest octave you can currently reach.",
      "Picking a chord type writes the chord's Length and note Offsets into the current preset's Chord settings, just as editing them by hand would. " +
      "Strum and the other Chord settings are left alone. Save the preset if you want to keep the chord.",
      "With Chord mode off, or while the MiniFreak is learning a chord, every key plays normally.",
      "Only the built-in keyboard is affected. Incoming MIDI notes pass through untouched.",
    ] },
    { title: "Removing it", text: [
      "Flash your firmware again with this mod switched off, or flash the unmodified package by choosing no mods.",
    ] },
    { title: "How it works", text: [
      "A 152-byte hook is added after the end of the main (CM4) firmware. The keyboard's note handler at 0x081601dc branches to it. " +
      "For chord-type keys it sets the Chord parameters and swallows the note; every other note continues into the original code. " +
      "The source and design notes are linked below.",
    ] },
  ],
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
