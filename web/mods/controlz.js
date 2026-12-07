// Test mod: proves that a modified firmware flashes and boots, and changes nothing that matters.

export default {
  id: "controlz",
  name: "Flash test: “Controlz”",
  version: "1.0.0",
  status: "test",
  category: "Test",
  author: "SuperFreaky",
  summary: "Renames the Utility menu entry “Controls” to “Controlz”. Use it to check that modded firmware flashes and boots on your MiniFreak.",
  howTo: ["After flashing, press Shift + Utility (Sound Edit button) and look for “Controlz” in the list."],
  notes: "Changes a single letter of text. Nothing else.",
  tested: ["Flashed on a MiniFreak, firmware 5.0.1.2787 (2026-12-07)."],
  firmware: {
    "5.0.1.2787": {
      // File offset of the final "s" of "\0Controls\0" in the CM4 image.
      main_CM4: [{ at: 608663, from: "73", to: "7a" }],
    },
  },
};
