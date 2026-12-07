"""SuperFreaky command line: inspect, repack and flash Arturia MiniFreak firmware packages."""

from __future__ import annotations

import argparse
import os
import sys

from . import __version__
from . import minifreak as mf


def _print_mf_image(img: mf.MFImage, index: int | None = None) -> bool:
    tag = f"[{index}] " if index is not None else ""
    ok = img.checksum_ok and img.header.reserved_clean
    load = f"0x{img.load_address:08x}" if img.load_address is not None else "?"
    print(f"{tag}{img.role:<10} {img.description}")
    print(f"      file       : {img.path}")
    print(f"      payload    : {len(img.payload)} bytes (0x{len(img.payload):x}), padding {len(img.padding)}")
    print(f"      checksum   : 0x{img.header.checksum:02x} ({'ok' if img.checksum_ok else 'MISMATCH, computed 0x%02x' % mf.xor_checksum(img.payload + img.padding)})")
    if not img.header.reserved_clean:
        print("      WARNING    : reserved header bytes are non-zero (unknown header variant)")
    print(f"      initial SP : 0x{img.initial_sp:08x}")
    print(f"      reset      : 0x{img.reset_vector:08x}  (inferred load address {load})")
    return ok


def _cmd_mf_info(args: argparse.Namespace) -> int:
    if os.path.isdir(args.path):
        pkg = mf.load_package(args.path)
        print(f"MiniFreak firmware package {pkg.version} ({pkg.info.get('date', '?')})")
        print(f"vendor id {pkg.info.get('vendorid')}, product id {pkg.info.get('productid')}, method {pkg.info.get('method')}")
        print()
        ok = all([_print_mf_image(img, i) for i, img in enumerate(pkg.images)])
    else:
        ok = _print_mf_image(mf.load_image(args.path))
    return 0 if ok else 1


def _cmd_mf_extract(args: argparse.Namespace) -> int:
    img = mf.load_image(args.file)
    out = args.output or os.path.basename(args.file).split("__", 1)[0] + ".payload.bin"
    with open(out, "wb") as fh:
        fh.write(img.payload)
    load = f"0x{img.load_address:08x}" if img.load_address is not None else "unknown"
    print(f"wrote {len(img.payload)} bytes to {out} (load address {load})")
    return 0


def _cmd_mf_repack(args: argparse.Namespace) -> int:
    original = mf.load_image(args.original)
    with open(args.payload, "rb") as fh:
        payload = fh.read()
    data = mf.repack(original, payload, allow_resize=args.allow_resize)
    with open(args.output, "wb") as fh:
        fh.write(data)
    print(f"wrote {len(data)} bytes to {args.output} (checksum 0x{data[1]:02x})")
    return 0


def _cmd_mf_replace_string(args: argparse.Namespace) -> int:
    img = mf.load_image(args.file)
    payload = mf.replace_string(img, args.old, args.new)
    data = mf.repack(img, payload)
    with open(args.output, "wb") as fh:
        fh.write(data)
    print(f"replaced {args.old!r} -> {args.new!r}; wrote {args.output} (checksum 0x{data[1]:02x})")
    return 0


def _cmd_mf_pack(args: argparse.Namespace) -> int:
    mf.pack_package(args.directory, args.output)
    print(f"wrote {args.output}")
    return 0


def _package_dir(path: str, tmp: str) -> str:
    """Accept a package directory or a .zip/.mnf; return a directory."""
    if os.path.isdir(path):
        return path
    import zipfile

    with zipfile.ZipFile(path) as zf:
        for name in zf.namelist():
            if "/" in name or "\\" in name or name.startswith("."):
                raise SystemExit(f"refusing archive entry with a path: {name!r}")
        zf.extractall(tmp)
    return tmp


def _cmd_mf_detect(args: argparse.Namespace) -> int:
    from . import mfdfu

    d = mfdfu.find_device()
    if d is None:
        print("no MiniFreak (1c75:0602) found")
        return 1
    print(f"found MiniFreak: {d.describe()}")
    if d.bootloader:
        t = mfdfu.PyUsbTransport(d)
        try:
            print(f"DFU status: {mfdfu.get_status(t)}")
        finally:
            t.close()
    return 0


def _cmd_mf_flash(args: argparse.Namespace) -> int:
    import tempfile
    import time

    from . import mfdfu

    with tempfile.TemporaryDirectory() as tmp:
        directory = _package_dir(args.package, tmp)
        pkg, images = mfdfu.plan(directory)
        total = sum(len(i.data) for i in images)
        print(f"package {pkg.version}: {len(images)} images, {total} bytes")
        for img in images:
            print(f"  {img.image_num} {img.role:10s} {len(img.data):7d} bytes  {img.file_name}")

        if args.dry_run:
            t = mfdfu.RecordingTransport()
            mfdfu.flash_all(t, images, log=lambda s: None)
            outs = sum(1 for r in t.log if r[0] == "out")
            print(f"dry run OK: {outs} OUT requests, {len(t.log) - outs} status polls")
            return 0

        busy = mfdfu.conflicting_processes()
        if busy and not args.force:
            print(f"quit these first (they hold the USB interface): {', '.join(busy)}  (or pass --force)")
            return 1

        dev = mfdfu.find_device()
        if dev is None:
            print("no MiniFreak found. Connect USB (or hold Shift + Oct- while powering on for the bootloader).")
            return 1
        print(f"found MiniFreak: {dev.describe()}")
        if not args.yes:
            ans = input("Flash this package? It takes ~8 minutes; do not unplug or power off. [y/N] ")
            if ans.strip().lower() not in ("y", "yes"):
                print("aborted")
                return 1
        if not dev.bootloader:
            print("rebooting into the bootloader (0xF2)...")
            mfdfu.enter_bootloader(dev)
            dev = mfdfu.wait_for_bootloader()
            print(f"bootloader ready: {dev.describe()}")

        t = mfdfu.PyUsbTransport(dev)
        start = time.monotonic()
        last = [0.0]

        def progress(img, done, n):
            now = time.monotonic()
            if done == n or now - last[0] > 0.5:
                last[0] = now
                print(f"\r  image {img.image_num} {img.role:10s} {100 * done // n:3d}%  ({now - start:5.0f}s)",
                      end="" if done < n else "\n", flush=True)

        try:
            mfdfu.flash_all(t, images, progress=progress)
        finally:
            try:
                t.close()
            except Exception:
                pass
        print(f"done in {time.monotonic() - start:.0f}s; the MiniFreak should now reboot.")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="superfreaky",
        description="Inspect, repack and flash Arturia MiniFreak firmware (mods: use the web loader).",
    )
    parser.add_argument("--version", action="version", version=f"superfreaky {__version__}")
    mf_sub = parser.add_subparsers(dest="command", required=True)

    p_mfi = mf_sub.add_parser("info", help="show headers/checksums for a package dir or one .bin")
    p_mfi.add_argument("path", help="package directory (with info.json) or a single .bin")
    p_mfi.set_defaults(func=_cmd_mf_info)

    p_mfe = mf_sub.add_parser("extract", help="strip the 64-byte header -> raw flash payload")
    p_mfe.add_argument("file", help="path to one MiniFreak .bin image")
    p_mfe.add_argument("-o", "--output", help="output path (default: <role>.payload.bin)")
    p_mfe.set_defaults(func=_cmd_mf_extract)

    p_mfr = mf_sub.add_parser("repack", help="wrap a patched payload back into a flashable .bin")
    p_mfr.add_argument("original", help="the original .bin the payload was extracted from")
    p_mfr.add_argument("payload", help="patched raw payload")
    p_mfr.add_argument("-o", "--output", required=True, help="output .bin path")
    p_mfr.add_argument("--allow-resize", action="store_true", help="permit a payload size change")
    p_mfr.set_defaults(func=_cmd_mf_repack)

    p_mfs = mf_sub.add_parser("replace-string", help="same-length string patch (safe first test)")
    p_mfs.add_argument("file", help="MiniFreak .bin image")
    p_mfs.add_argument("old")
    p_mfs.add_argument("new")
    p_mfs.add_argument("-o", "--output", required=True, help="output .bin path")
    p_mfs.set_defaults(func=_cmd_mf_replace_string)

    p_mfp = mf_sub.add_parser("pack", help="zip a package directory like Arturia's (stored, info.json first)")
    p_mfp.add_argument("directory", help="package directory containing info.json + images")
    p_mfp.add_argument("-o", "--output", required=True, help="output .zip/.mnf path")
    p_mfp.set_defaults(func=_cmd_mf_pack)

    p_mfd = mf_sub.add_parser("detect", help="find a connected MiniFreak over USB (read-only)")
    p_mfd.set_defaults(func=_cmd_mf_detect)

    p_mff = mf_sub.add_parser("flash", help="flash a package over USB DFU (no Arturia software)")
    p_mff.add_argument("package", help="package directory, .zip or .mnf")
    p_mff.add_argument("--dry-run", action="store_true", help="validate and simulate; touch no device")
    p_mff.add_argument("-y", "--yes", action="store_true", help="don't ask for confirmation")
    p_mff.add_argument("--force", action="store_true", help="flash even if Arturia apps are running")
    p_mff.set_defaults(func=_cmd_mf_flash)

    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
