#!/usr/bin/env python3
"""Assemble the one-finger-chords hook and print the bytes for web/mods/one-finger-chords.js.

Needs llvm-mc (Homebrew: `brew install llvm`) and capstone (pip) for the check.
Usage: python scripts/build_chord_patch.py [--check web/mods/one-finger-chords.js]

The output contains only our own hook code and branch bytes, never Arturia
firmware bytes, apart from the 4 original bytes the patch verifies before
overwriting them.
"""
from __future__ import annotations

import argparse
import re
import shutil
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "mods" / "one-finger-chords" / "hook_5_0_1.s"

HEADER = 0x40
BASE = 0x08120000
HOOK_ADDR = 0x081B9CE0
SITE = 0x081601DC
SITE_ORIG = bytes([0x30, 0xB5, 0x04, 0x46])  # push {r4,r5,lr}; mov r4,r0
STOCK_PAYLOAD_LEN = 0x99CE0
EXPECT_CALLS = {0x08137E68}  # setCtrl
EXPECT_JUMPS = {0x081601E0}  # resume after the relocated instructions


def find_tool(name: str) -> str:
    for cand in (shutil.which(name), f"/opt/homebrew/opt/llvm/bin/{name}",
                 f"/opt/homebrew/opt/llvm@20/bin/{name}", f"/usr/local/opt/llvm/bin/{name}"):
        if cand and Path(cand).exists():
            return cand
    sys.exit(f"{name} not found (brew install llvm)")


def text_section(elf: bytes) -> bytes:
    shoff, = struct.unpack_from("<I", elf, 0x20)
    shentsize, shnum, shstrndx = struct.unpack_from("<HHH", elf, 0x2E)
    secs = [struct.unpack_from("<IIIIIIIIII", elf, shoff + i * shentsize) for i in range(shnum)]
    strtab_off = secs[shstrndx][4]
    for name, _type, _flags, _addr, off, size, *_ in secs:
        end = elf.index(b"\0", strtab_off + name)
        if elf[strtab_off + name:end] == b".text":
            return elf[off:off + size]
        if elf[strtab_off + name:end].startswith(b".rel"):
            if size:
                sys.exit("unexpected relocations in hook object")
    sys.exit("no .text section")


def assemble() -> bytes:
    mc = find_tool("llvm-mc")
    with tempfile.TemporaryDirectory() as d:
        obj = Path(d) / "hook.o"
        subprocess.run([mc, "-triple=thumbv7em-none-eabi", "-mcpu=cortex-m4", "-filetype=obj",
                        str(SRC), "-o", str(obj)], check=True)
        code = text_section(obj.read_bytes())
    return code + b"\0" * (-len(code) % 4)


def bw(src: int, dst: int) -> bytes:
    """Thumb-2 B.W (encoding T4) from src to dst."""
    off = dst - (src + 4)
    assert -(1 << 24) <= off < (1 << 24) and off % 2 == 0
    s = (off >> 24) & 1
    i1, i2 = (off >> 23) & 1, (off >> 22) & 1
    j1, j2 = (1 - i1) ^ s, (1 - i2) ^ s
    hi = 0xF000 | (s << 10) | ((off >> 12) & 0x3FF)
    lo = 0x9000 | (j1 << 13) | (j2 << 11) | ((off >> 1) & 0x7FF)
    return struct.pack("<HH", hi, lo)


def verify(code: bytes, site: bytes) -> None:
    import capstone
    md = capstone.Cs(capstone.CS_ARCH_ARM, capstone.CS_MODE_THUMB | capstone.CS_MODE_MCLASS)
    calls, jumps = set(), set()
    for i in md.disasm(code, HOOK_ADDR):
        if i.mnemonic in ("bl", "b.w"):
            t = int(i.op_str.lstrip("#"), 16)
            (calls if i.mnemonic == "bl" else jumps).add(t)
    assert calls == EXPECT_CALLS, [hex(c) for c in calls]
    assert jumps == EXPECT_JUMPS, [hex(j) for j in jumps]
    (site_insn,) = md.disasm(site, SITE)
    assert site_insn.mnemonic == "b.w" and int(site_insn.op_str.lstrip("#"), 16) == HOOK_ADDR


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", type=Path, help="fail unless this mod file carries the same bytes")
    args = ap.parse_args()

    code = assemble()
    site = bw(SITE, HOOK_ADDR)
    verify(code, site)
    new_len = STOCK_PAYLOAD_LEN + len(code)
    assert HOOK_ADDR + len(code) <= 0x081C0000, "hook must stay inside flash sector 5"

    print(f"hook: {len(code)} bytes at {HOOK_ADDR:#x}; payload length {STOCK_PAYLOAD_LEN:#x} -> {new_len:#x}")
    print(f"site {SITE:#x}: {SITE_ORIG.hex()} -> {site.hex()} (file offset {HEADER + SITE - BASE})")
    print(f'code hex: "{code.hex()}"')

    if args.check:
        js = args.check.read_text()
        m = re.search(r'CHORD_HOOK_HEX\s*=\s*"([0-9a-f]+)"', js)
        if not m or m.group(1) != code.hex():
            sys.exit(f"{args.check}: CHORD_HOOK_HEX does not match the assembled hook")
        if f'"{site.hex()}"' not in js:
            sys.exit(f"{args.check}: site branch bytes {site.hex()} not found")
        print(f"{args.check}: matches")


if __name__ == "__main__":
    main()
