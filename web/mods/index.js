// The mod catalog. To add a mod: create web/mods/<id>.js (see README.md) and list it here.
import oneFingerChords from "./one-finger-chords.js";
import controlz from "./controlz.js";
import { validateMod } from "../mf.js";

export const MODS = [oneFingerChords, controlz].map(validateMod);
