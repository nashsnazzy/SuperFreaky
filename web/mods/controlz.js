// Test mod: proves that a modified firmware flashes and boots, and changes nothing that matters.

const ART = `<svg viewBox="0 0 200 110" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="40" y="8" width="120" height="94" rx="4"/>
  <path d="M56 30h60M56 80h54"/>
  <rect x="50" y="45" width="100" height="20" rx="2" stroke="var(--accent)"/>
  <path d="M60 55h42" stroke="var(--accent)"/>
  <path d="M118 50h12l-12 10h12" stroke="var(--accent)" stroke-width="2.6"/>
  <path d="M168 34l12-7M170 55h14M168 76l12 7" stroke-dasharray="2 4"/>
</svg>`;

export default {
  id: "controlz",
  name: "Flash test",
  version: "1.0.0",
  status: "test",
  category: "Test",
  author: "SuperFreaky",
  summary: "Renames the Utility menu entry “Controls” to “Controlz”. Flash it first to check that modded firmware works on your MiniFreak.",
  art: ART,
  source: "https://github.com/nashsnazzy/SuperFreaky/blob/main/web/mods/controlz.js",
  discussion: 2,
  tested: ["Flashed on a MiniFreak, firmware 5.0.1.2787 (2026-12-07)."],
  manual: [
    { title: "What it does", text: [
      "Changes one letter of text in the Utility menu: “Controls” becomes “Controlz”. Nothing else changes.",
      "It's the safest possible mod, so use it to check the whole process (loading your firmware, connecting, flashing, booting) before you try real mods.",
    ] },
    { title: "Checking it worked", steps: [
      "Flash your firmware with this mod added.",
      "When the MiniFreak has restarted, open the Utility menu (hold Shift and press Sound Edit).",
      "Look for “Controlz” in the list.",
    ] },
    { title: "Removing it", text: ["Flash again without it, or flash the unmodified package by choosing no mods."] },
  ],
  firmware: {
    "5.0.1.2787": {
      // File offset of the final "s" of "\0Controls\0" in the CM4 image.
      main_CM4: [{ at: 608663, from: "73", to: "7a" }],
    },
  },
};
