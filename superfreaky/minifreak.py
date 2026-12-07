"""Parser/repacker for the Arturia MiniFreak firmware package.

The MiniFreak update is a directory (shipped as ``minifreak__X_Y_Z.zip``)
holding an ``info.json`` plus one ``.bin`` per programmable chip:

    image  file prefix           target
    0      minifreak_main_CM4    main MCU, Cortex-M4 core  (dual-core STM32H7)
    1      minifreak_main_CM7    main MCU, Cortex-M7 core  (dual-core STM32H7)
    2      minifreak_fx          FX processor              (STM32H7, Cortex-M7)
    3..6   minifreak_ui_*        panel MCUs: screen, matrix, ribbon, kbd

Every ``.bin`` has the same 64-byte header, followed by a raw Cortex-M flash
image (vector table first).

Header layout (verified on all seven 5.0.1 images):

    offset  size  field
    0x00    u8    magic      = 0x80
    0x01    u8    checksum   = XOR of every payload byte
    0x02    6     zero
    0x08    u32   length     = payload length in bytes (little-endian)
    0x0C    52    zero
    0x40    ...   payload    (some files carry a few bytes of zero padding
                              past ``length``; zeros don't affect the XOR)

Load addresses / cores below are *inferred* from each image's vector table
(initial SP region + reset-vector region), not from Arturia documentation.
"""

from __future__ import annotations

import json
import os
import struct
from dataclasses import dataclass
from functools import reduce

HEADER_SIZE = 0x40
MAGIC = 0x80

# Role (file-name prefix after "minifreak_") -> (description, inferred flash base).
ROLES: dict[str, tuple[str, int]] = {
    "main_CM7": ("main MCU, Cortex-M7 core (STM32H7 dual-core)", 0x08000000),
    "main_CM4": ("main MCU, Cortex-M4 core (STM32H7 dual-core, flash bank 2)", 0x08120000),
    "fx": ("FX processor (STM32H7, Cortex-M7)", 0x08000000),
    "ui_screen": ("UI MCU: screen", 0x08000000),
    "ui_matrix": ("UI MCU: button/LED matrix", 0x08000000),
    "ui_ribbon": ("UI MCU: touch strips", 0x08000000),
    "ui_kbd": ("UI MCU: keyboard", 0x08000000),
}


def xor_checksum(payload: bytes) -> int:
    return reduce(lambda acc, b: acc ^ b, payload, 0)


@dataclass(frozen=True)
class MFHeader:
    magic: int
    checksum: int
    length: int
    raw: bytes

    @property
    def reserved_clean(self) -> bool:
        return self.raw[2:8] == bytes(6) and self.raw[0x0C:HEADER_SIZE] == bytes(HEADER_SIZE - 0x0C)


@dataclass(frozen=True)
class MFImage:
    path: str
    role: str
    header: MFHeader
    payload: bytes  # exactly ``header.length`` bytes
    padding: bytes  # bytes after the payload (zero in every known image)

    @property
    def checksum_ok(self) -> bool:
        return xor_checksum(self.payload + self.padding) == self.header.checksum

    @property
    def initial_sp(self) -> int:
        return struct.unpack_from("<I", self.payload, 0)[0]

    @property
    def reset_vector(self) -> int:
        return struct.unpack_from("<I", self.payload, 4)[0]

    @property
    def description(self) -> str:
        return ROLES.get(self.role, ("unknown target", 0))[0]

    @property
    def load_address(self) -> int | None:
        entry = ROLES.get(self.role)
        return entry[1] if entry else None


def role_from_filename(path: str) -> str:
    """``minifreak_main_CM4__fw5_0_1_...bin`` -> ``main_CM4``."""
    stem = os.path.basename(path).split("__", 1)[0]
    return stem[len("minifreak_"):] if stem.startswith("minifreak_") else stem


def parse_header(data: bytes) -> MFHeader:
    if len(data) < HEADER_SIZE:
        raise ValueError(f"file too small for header ({len(data)} < {HEADER_SIZE})")
    raw = bytes(data[:HEADER_SIZE])
    if raw[0] != MAGIC:
        raise ValueError(f"bad magic 0x{raw[0]:02x} (expected 0x{MAGIC:02x})")
    length = struct.unpack_from("<I", raw, 8)[0]
    return MFHeader(magic=raw[0], checksum=raw[1], length=length, raw=raw)


def parse_image(data: bytes, path: str = "<bytes>") -> MFImage:
    header = parse_header(data)
    end = HEADER_SIZE + header.length
    if end > len(data):
        raise ValueError(f"truncated payload: header says {header.length} bytes, file has {len(data) - HEADER_SIZE}")
    return MFImage(
        path=path,
        role=role_from_filename(path),
        header=header,
        payload=bytes(data[HEADER_SIZE:end]),
        padding=bytes(data[end:]),
    )


def load_image(path: str) -> MFImage:
    with open(path, "rb") as fh:
        return parse_image(fh.read(), path)


def build_image(payload: bytes, padding: bytes = b"") -> bytes:
    """Wrap a raw flash payload in a MiniFreak header with a fresh checksum."""
    header = bytearray(HEADER_SIZE)
    header[0] = MAGIC
    header[1] = xor_checksum(payload + padding)
    struct.pack_into("<I", header, 8, len(payload))
    return bytes(header) + payload + padding


def repack(original: MFImage, new_payload: bytes, allow_resize: bool = False) -> bytes:
    """Rebuild ``original`` around a patched payload, keeping its padding."""
    if len(new_payload) != len(original.payload) and not allow_resize:
        raise ValueError(
            f"patched payload is {len(new_payload)} bytes, original is {len(original.payload)}; "
            "pass allow_resize=True if that is intended"
        )
    return build_image(new_payload, original.padding)


@dataclass(frozen=True)
class MFPackage:
    directory: str
    info: dict
    images: list[MFImage]  # ordered by image_num

    @property
    def version(self) -> str:
        return self.info.get("version_number", "?")


def load_package(directory: str) -> MFPackage:
    with open(os.path.join(directory, "info.json"), encoding="utf-8") as fh:
        info = json.load(fh)
    entries = sorted(info.get("images", []), key=lambda e: e["image_num"])
    images = [load_image(os.path.join(directory, e["file_name"])) for e in entries]
    return MFPackage(directory=directory, info=info, images=images)


def replace_string(image: MFImage, old: str, new: str) -> bytes:
    """Return a patched payload with one standalone C string ``old`` replaced by ``new``.

    Guard rails (a string patch is the safest possible first modification):
    - ``new`` must be the same length, printable ASCII, so no layout shifts;
    - ``old`` must occur exactly once as a whole NUL-delimited string;
    - no aligned 32-bit word in the image may point *inside* the string (the
      linker merges string tails, e.g. "Scale" inside "Global Scale"), so the
      edit can't leak into another string. movw/movt-built pointers are not
      checked; string literals in this firmware are loaded via literal pools.
    """
    if len(old) != len(new):
        raise ValueError("replacement must be the same length")
    if not all(0x20 <= ord(c) < 0x7F for c in new):
        raise ValueError("replacement must be printable ASCII")
    if image.load_address is None:
        raise ValueError(f"unknown load address for image role {image.role!r}")
    payload = image.payload
    needle = b"\0" + old.encode("ascii") + b"\0"
    hits = []
    start = 0
    while (i := payload.find(needle, start)) != -1:
        hits.append(i + 1)
        start = i + 1
    if len(hits) != 1:
        raise ValueError(f"{old!r} occurs {len(hits)} times as a standalone string (need exactly 1)")
    off = hits[0]
    addr = image.load_address + off
    interior = set(range(addr + 1, addr + len(old)))
    for i in range(0, len(payload) - 3, 4):
        if struct.unpack_from("<I", payload, i)[0] in interior:
            raise ValueError(f"a pointer at payload+0x{i:x} points inside {old!r}; refusing")
    return payload[:off] + new.encode("ascii") + payload[off + len(old):]


def pack_package(directory: str, out_path: str) -> None:
    """Zip a package directory the way Arturia ships it: stored (uncompressed),
    ``info.json`` first, then the images in ``image_num`` order."""
    import zipfile

    pkg = load_package(directory)  # also validates every image header/checksum
    bad = [img.path for img in pkg.images if not img.checksum_ok]
    if bad:
        raise ValueError(f"checksum mismatch in {bad}")
    entries = sorted(pkg.info["images"], key=lambda e: e["image_num"])
    names = ["info.json"] + [e["file_name"] for e in entries]
    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_STORED) as zf:
        for name in names:
            zf.write(os.path.join(directory, name), arcname=name)
