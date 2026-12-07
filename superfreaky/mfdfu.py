"""USB DFU flasher for the Arturia MiniFreak (no Arturia software needed).

Protocol, as documented by arti5an/minifreak-tools ``docs/protocol.md`` (passive
capture of a stock 5.0.0 -> 5.0.1 update) and consistent with our own reading of
the CM4 firmware's USB request handler (``0xF2`` -> reboot to bootloader):

* Runtime mode ("MiniFreak", DFU interface 1, protocol 1):
  ``0x21 0xF2 wValue=0 wIndex=1`` reboots into the bootloader.
* Bootloader ("Firmware Updater", bcdDevice 0, DFU interface 1, protocol 2,
  plain DFU 1.1, wTransferSize 64). For every image, in ``image_num`` order::

      0x21 0xF4 wValue=image_num                  select image
      DFU_DNLOAD wValue=block (from 0), 64-byte chunks of the .bin *file*
                 (64-byte MiniFreak header included), each followed by
                 two DFU_GETSTATUS polls
      DFU_DNLOAD wValue=nblocks, wLength=0        end of image
      DFU_GETSTATUS

  then ``0x21 0xF3`` (finalise; the device reboots) and one last status poll.

The protocol logic only talks to a small ``Transport`` (two control-transfer
methods), so it can be ported 1:1 to WebUSB later.
"""

from __future__ import annotations

import os
import subprocess
import time
from dataclasses import dataclass
from typing import Callable, Protocol

from . import minifreak as mf

VID = 0x1C75
PID = 0x0602
DFU_INTERFACE = 1
BLOCK = 64

REQ_OUT = 0x21  # class | interface | host-to-device
REQ_IN = 0xA1

DFU_DNLOAD = 0x01
DFU_GETSTATUS = 0x03
DFU_CLRSTATUS = 0x04
ARTURIA_ENTER_BOOTLOADER = 0xF2
ARTURIA_FINALISE = 0xF3
ARTURIA_SELECT_IMAGE = 0xF4

DFU_STATES = {
    0: "appIDLE", 1: "appDETACH", 2: "dfuIDLE", 3: "dfuDNLOAD-SYNC", 4: "dfuDNBUSY",
    5: "dfuDNLOAD-IDLE", 6: "dfuMANIFEST-SYNC", 7: "dfuMANIFEST", 8: "dfuMANIFEST-WAIT-RESET",
    9: "dfuUPLOAD-IDLE", 10: "dfuERROR",
}
DFU_OK_STATES = {2, 5}  # idle / download-idle: ready for the next block
DFU_BUSY_STATES = {3, 4}

ARTURIA_PROCESSES = ("MiniFreak V", "ArturiaSoftwareCenterAgent", "Arturia Software Center")


class FlashError(RuntimeError):
    pass


class Transport(Protocol):
    def ctrl_out(self, request: int, value: int, index: int, data: bytes = b"") -> None: ...
    def ctrl_in(self, request: int, value: int, index: int, length: int) -> bytes: ...


@dataclass(frozen=True)
class DfuStatus:
    status: int
    poll_ms: int
    state: int

    @classmethod
    def parse(cls, raw: bytes) -> "DfuStatus":
        if len(raw) < 6:
            raise FlashError(f"short DFU_GETSTATUS reply: {raw.hex()}")
        return cls(status=raw[0], poll_ms=raw[1] | raw[2] << 8 | raw[3] << 16, state=raw[4])

    def __str__(self) -> str:
        return f"status={self.status} state={DFU_STATES.get(self.state, self.state)} poll={self.poll_ms}ms"


# ---------------------------------------------------------------- planning

@dataclass(frozen=True)
class PlannedImage:
    image_num: int
    role: str
    file_name: str
    data: bytes  # whole .bin file, header included

    @property
    def blocks(self) -> int:
        return (len(self.data) + BLOCK - 1) // BLOCK


def plan(package_dir: str) -> tuple[mf.MFPackage, list[PlannedImage]]:
    """Validate a package directory and return the images in send order."""
    pkg = mf.load_package(package_dir)
    info = pkg.info
    if int(str(info.get("vendorid", "0")), 16) != VID or int(str(info.get("productid", "0")), 16) != PID:
        raise FlashError(f"info.json is not a MiniFreak package (vendor {info.get('vendorid')}, product {info.get('productid')})")
    if info.get("method") != "dfu":
        raise FlashError(f"unsupported update method {info.get('method')!r}")
    entries = sorted(info["images"], key=lambda e: e["image_num"])
    nums = [e["image_num"] for e in entries]
    if nums != list(range(7)):
        raise FlashError(f"expected images 0..6, got {nums}")
    out = []
    for e, img in zip(entries, pkg.images):
        if not img.checksum_ok:
            raise FlashError(f"{e['file_name']}: header checksum mismatch, refusing to flash")
        with open(os.path.join(package_dir, e["file_name"]), "rb") as fh:
            data = fh.read()
        out.append(PlannedImage(e["image_num"], img.role, e["file_name"], data))
    return pkg, out


# ---------------------------------------------------------------- protocol

def get_status(t: Transport) -> DfuStatus:
    return DfuStatus.parse(t.ctrl_in(DFU_GETSTATUS, 0, 0, 6))


def wait_ready(t: Transport, polls: int = 2, timeout_s: float = 10.0) -> DfuStatus:
    """Poll DFU_GETSTATUS (at least ``polls`` times, like the stock updater)
    until the device is idle again; raise on any DFU error."""
    deadline = time.monotonic() + timeout_s
    n = 0
    while True:
        st = get_status(t)
        n += 1
        if st.status != 0 or st.state == 10:
            raise FlashError(f"device reported a DFU error: {st}")
        if st.state not in DFU_OK_STATES | DFU_BUSY_STATES:
            raise FlashError(f"unexpected DFU state: {st}")
        if st.state in DFU_OK_STATES and n >= polls:
            return st
        if time.monotonic() > deadline:
            raise FlashError(f"device stayed busy for {timeout_s}s: {st}")
        if st.poll_ms:
            time.sleep(min(st.poll_ms, 1000) / 1000)


def flash_image(t: Transport, img: PlannedImage, progress: Callable[[int, int], None] | None = None) -> None:
    t.ctrl_out(ARTURIA_SELECT_IMAGE, img.image_num, 0)
    n = img.blocks
    for block in range(n):
        t.ctrl_out(DFU_DNLOAD, block, 0, img.data[block * BLOCK:(block + 1) * BLOCK])
        wait_ready(t, polls=2)
        if progress:
            progress(block + 1, n)
    t.ctrl_out(DFU_DNLOAD, n, 0, b"")  # zero-length block ends the image
    wait_ready(t, polls=1)


def finalise(t: Transport) -> None:
    t.ctrl_out(ARTURIA_FINALISE, 0, 0)
    try:
        get_status(t)
    except Exception:
        pass  # the device may already be rebooting


def flash_all(t: Transport, images: list[PlannedImage],
              log: Callable[[str], None] = print,
              progress: Callable[[PlannedImage, int, int], None] | None = None) -> None:
    st = get_status(t)
    if st.state == 10 or st.status != 0:
        log(f"device in error state ({st}); sending DFU_CLRSTATUS")
        t.ctrl_out(DFU_CLRSTATUS, 0, 0)
        st = get_status(t)
    if st.state not in DFU_OK_STATES:
        raise FlashError(f"bootloader not idle before flashing: {st}")
    for img in images:
        log(f"image {img.image_num} {img.role}: {len(img.data)} bytes, {img.blocks} blocks")
        flash_image(t, img, (lambda d, n, img=img: progress(img, d, n)) if progress else None)
    log("finalising (device will reboot)")
    finalise(t)


# ---------------------------------------------------------------- pyusb transport

def _backend():
    import usb.backend.libusb1 as libusb1

    for path in ("/opt/homebrew/lib/libusb-1.0.dylib", "/usr/local/lib/libusb-1.0.dylib"):
        if os.path.exists(path):
            return libusb1.get_backend(find_library=lambda _x, p=path: p)
    be = libusb1.get_backend()
    if be is None:
        raise FlashError("libusb not found (macOS: `brew install libusb`)")
    return be


@dataclass
class Device:
    dev: object
    bootloader: bool
    product: str

    def describe(self) -> str:
        return f"{self.product!r} ({'bootloader' if self.bootloader else 'normal mode'})"


def find_device() -> Device | None:
    import usb.core
    import usb.util

    dev = usb.core.find(idVendor=VID, idProduct=PID, backend=_backend())
    if dev is None:
        return None
    try:
        product = usb.util.get_string(dev, dev.iProduct) or ""
    except Exception:
        product = ""
    proto = None
    for intf in dev.get_active_configuration():
        if intf.bInterfaceNumber == DFU_INTERFACE and intf.bInterfaceClass == 0xFE and intf.bInterfaceSubClass == 1:
            proto = intf.bInterfaceProtocol
    return Device(dev, bootloader=(proto == 2), product=product)


class PyUsbTransport:
    def __init__(self, device: Device, timeout_ms: int = 5000):
        import usb.util

        self.dev = device.dev
        self.timeout = timeout_ms
        try:
            usb.util.claim_interface(self.dev, DFU_INTERFACE)
            self.claimed = True
        except Exception as exc:  # another program holds it
            raise FlashError(
                f"could not claim the DFU interface ({exc}). Quit MiniFreak V / Arturia Software Center and retry."
            ) from exc

    def ctrl_out(self, request: int, value: int, index: int, data: bytes = b"") -> None:
        self.dev.ctrl_transfer(REQ_OUT, request, value, index, data, timeout=self.timeout)

    def ctrl_in(self, request: int, value: int, index: int, length: int) -> bytes:
        return bytes(self.dev.ctrl_transfer(REQ_IN, request, value, index, length, timeout=self.timeout))

    def close(self) -> None:
        import usb.util

        try:
            usb.util.release_interface(self.dev, DFU_INTERFACE)
        finally:
            usb.util.dispose_resources(self.dev)


def enter_bootloader(device: Device) -> None:
    """Ask a running MiniFreak to reboot into its bootloader (0xF2)."""
    try:
        device.dev.ctrl_transfer(REQ_OUT, ARTURIA_ENTER_BOOTLOADER, 0, DFU_INTERFACE, b"", timeout=2000)
    except Exception:
        pass  # it may drop off the bus before acknowledging


def wait_for_bootloader(timeout_s: float = 30.0) -> Device:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        time.sleep(1.0)
        try:
            d = find_device()
        except Exception:
            d = None
        if d and d.bootloader:
            return d
    raise FlashError("the MiniFreak did not come back as 'Firmware Updater'; enter it manually (Shift + Oct- at power-on)")


def conflicting_processes() -> list[str]:
    found = []
    for name in ARTURIA_PROCESSES:
        r = subprocess.run(["pgrep", "-x", name], capture_output=True)
        if r.returncode == 0:
            found.append(name)
    return found


# ---------------------------------------------------------------- dry run

class RecordingTransport:
    """Fake bootloader for --dry-run / tests: always idle, records every request."""

    def __init__(self):
        self.log: list[tuple] = []

    def ctrl_out(self, request, value, index, data=b""):
        self.log.append(("out", request, value, index, len(data)))

    def ctrl_in(self, request, value, index, length):
        self.log.append(("in", request, value, index, length))
        return bytes([0, 0, 0, 0, 2, 0])
