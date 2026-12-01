#!/usr/bin/env python3
"""Flash the bright-byte firmware and keep everything that is on the board.

  1. backs up the drawings, panel / schedule / brightness settings and the device
     name from the running board (over WiFi) into backups/backup_YYYYMMDD_HHMM/
  2. builds and flashes the new firmware (USB, or --ota)
  3. waits for the board and puts it all back (drawings, panel settings, schedule,
     brightness)

Usage (from the project folder):
  python3 tools/flash.py                      USB, board at matrix.local
  python3 tools/flash.py --port /dev/cu.usbmodem3101
  python3 tools/flash.py --ota --host-ip 192.168.8.70   (your computer's IP, see README)
  python3 tools/flash.py --host 192.168.8.65  --user NAME --password SECRET
  python3 tools/flash.py --restore backups/backup_20261112_1000   only put a backup back
  python3 tools/flash.py --no-backup          the board is new / unreachable
  python3 tools/flash.py --full-brightness    build without the 50 % ceiling (100 % = panels' real full power)
  python3 tools/flash.py --lang de           the web page in German (default: English); only that language goes onto the board
  python3 tools/flash.py --host matrix8776.local --set-boot-color blue   only change the boot color (no restart)

A board keeps its id (matrixNNNN) and boot screen color over every flash: both are
in /device.json in the board's storage, which flashing never touches. Only a board
without an id yet (a new one, --no-backup, or a name without 4 digits at the end)
gets a new random name matrixNNNN (reachable at matrixNNNN.local); --new-name forces
one. The ids are kept in tools/board_ids.json so no two of the 10 boards share one
(--keep-name never gives one). With a new id the board also gets its boot screen color,
picked at random before flashing and fixed from then on: white, blue, forest or
gold (one color, the list is in boot_defaults.h), about 1 in 5 boards "mixed"
(all of them); --boot-color NAME
chooses it instead. A board without a color (--keep-name, older firmware's
/device.json) picks one the same way itself on its first boot and keeps it.

Not restored: the device name, hotspot and password (a flash does not touch
them; the password is never readable). The backup of /device is kept anyway.
Old backups work too: keys missing in them get the firmware's defaults.
"""
import argparse
import base64
import glob
import json
import random
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import build_web_page as page  # noqa: E402  (web_page.h in the language of --lang)
ENV = "matrixportal_esp32s3"
DEFAULT_PASSWORD_PREFIX = "matrix"   # settings.h: + the board id = its own WiFi and Settings > Web page login
OLD_DEFAULT_PASSWORD_PREFIX = "creativecoding"   # older firmware: creativecoding + the board id
OLD_DEFAULT_PASSWORD = "creativecoding1"     # firmware before the id was added to it
IDS_FILE = ROOT / "tools" / "board_ids.json"   # every id given out so far (never reused)
BOARD_COUNT = 10


def boot_palette():
    """The boot colors and the share of "mixed" boards, from boot_defaults.h
    (the firmware's list; tools/boot_admin.py writes it)."""
    text = (ROOT / "boot_defaults.h").read_text()
    block = text[text.index("#define BOOT_PALETTE_DEFAULTS"):]
    block = block[:block.index("\n\n")]
    names = tuple(re.findall(r'X\("([a-z0-9-]+)"', block))
    mixed = int(re.search(r"#define BOOT_MIXED_PERCENT (\d+)", text).group(1))
    return names, mixed / 100


BOOT_COLORS, MIXED_SHARE = boot_palette()   # MIXED_SHARE of the boards mix all colors


def pick_boot_color():
    return "mixed" if random.random() < MIXED_SHARE else random.choice(BOOT_COLORS)


def new_board_id(boot_color=None):
    """A random 4-digit id that no board got before; written down at once, so even a
    failed flash never gives the same id twice."""
    ids = json.loads(IDS_FILE.read_text()) if IDS_FILE.exists() else []
    used = {entry["id"] for entry in ids}
    while True:
        candidate = "%04d" % random.randint(1000, 9999)
        if candidate not in used:
            break
    entry = {"id": candidate, "time": datetime.now().isoformat(timespec="seconds"), "flashed": False}
    if boot_color:
        entry["bootColor"] = boot_color
    ids.append(entry)
    IDS_FILE.write_text(json.dumps(ids, indent=1) + "\n")
    return candidate


def mark_flashed(board_id):
    ids = json.loads(IDS_FILE.read_text())
    for entry in ids:
        if entry["id"] == board_id:
            entry["flashed"] = True
    IDS_FILE.write_text(json.dumps(ids, indent=1) + "\n")
    done = sum(entry["flashed"] for entry in ids)
    print(f"ids given out: {', '.join('matrix' + e['id'] + ('' if e['flashed'] else ' (not confirmed)') for e in ids)}")
    print(f"{done} of {BOARD_COUNT} boards named so far")


def set_boot_color(board, color):
    """Only the boot color: newer firmware saves it without a restart."""
    reply = board.call("/device/save", {"bootColor": color})
    restarting = not isinstance(reply, dict) or reply.get("restarting", True)   # older firmware always restarts
    print(f"boot color {color}" + (", the board restarts" if restarting else ", saved (shows at the next boot)"))


def rename(board, board_id, boot_color):
    """Last step: the new name changes the network name, so the board restarts under it.
    The boot color goes with it (one save, one restart)."""
    name = "matrix" + board_id
    try:
        board.call("/device/save", {"name": name, "bootColor": boot_color})
    except urllib.error.HTTPError as error:
        if error.code != 400:
            raise
        board.call("/device/save", {"name": name})   # firmware without bootColor
        print("(this firmware has no boot color)")
    fresh = Board(name + ".local", "", "")
    if wait_for_board(fresh, 60):
        print(f"board is now {name}.local, boot color {boot_color}")
    else:
        print(f"renamed to {name}, not reachable yet at {name}.local (check the board / network)")
    mark_flashed(board_id)


class Board:
    def __init__(self, host, user, password):
        self.base = "http://" + host
        self.auth = None
        self.password = password if user else ""   # also the OTA password (ota.ino)
        if user:
            self.auth = "Basic " + base64.b64encode(f"{user}:{password}".encode()).decode()

    def call(self, path, body=None, timeout=15):
        try:
            return self._call(path, body, timeout)
        except urllib.error.HTTPError as error:
            # Settings > Web page login: user = the board id (matrix3479 -> 3479),
            # password matrix3479 (older firmware: creativecoding3479, creativecoding1)
            match = re.search(r"(\d+)\.local", self.base)
            if error.code != 401 or self.auth or not match:
                raise
            board_id = match.group(1)
            for password in (DEFAULT_PASSWORD_PREFIX + board_id, OLD_DEFAULT_PASSWORD_PREFIX + board_id,
                             OLD_DEFAULT_PASSWORD):
                self.auth = "Basic " + base64.b64encode(f"{board_id}:{password}".encode()).decode()
                self.password = password
                try:
                    return self._call(path, body, timeout)
                except urllib.error.HTTPError as again:
                    if again.code != 401:
                        raise
            raise

    def _call(self, path, body=None, timeout=15):
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(self.base + path, data=data)
        if data is not None:
            request.add_header("Content-Type", "application/json")
        if self.auth:
            request.add_header("Authorization", self.auth)
        with urllib.request.urlopen(request, timeout=timeout) as reply:
            return json.loads(reply.read().decode() or "null")


def backup(board, folder):
    folder.mkdir(parents=True, exist_ok=True)

    def save(name, data):
        (folder / name).write_text(json.dumps(data, ensure_ascii=False))

    save("state.json", board.call("/state"))
    save("device.json", board.call("/device"))
    drawings = board_drawings(board)
    save("drawings_full.json", [board.call(f"/drawing?index={d['index']}") for d in drawings])
    print(f"backup: {folder} ({len(drawings)} drawings)")


def current_identity(folder):
    """(name, boot color) of the board from its backup, when its name ends in a
    4-digit id (matrix3479); None for a board without an id."""
    device = read(folder, "device.json", {})
    name = device.get("name", "")
    if not re.search(r"\d{4}$", name):
        return None
    return name, device.get("bootColor", "")


def board_drawings(board):
    """The pixel editor's drawings on the board ([] for firmware from before the pixel editor)."""
    try:
        return board.call("/drawings") or []
    except (urllib.error.HTTPError, json.JSONDecodeError):
        return []


def serial_module():
    """pyserial: from this Python, or the one PlatformIO brings along."""
    try:
        import serial
        return serial
    except ImportError:
        for site in glob.glob(str(Path.home() / ".platformio/penv/lib/python*/site-packages")):
            sys.path.append(site)
        try:
            import serial
            return serial
        except ImportError:
            return None


def ip_from_serial(port, seconds=60):
    """Restart the board over USB and read the IP it reports when its WiFi is up.
    The board's name is not known for sure after a flash (an older device.json, e.g.
    from another project, keeps its name), its IP is."""
    serial = serial_module()
    if not serial:
        print("(pyserial missing: can not read the IP from USB)")
        return None
    deadline = time.time() + seconds
    connection = None
    while time.time() < deadline and connection is None:
        try:
            connection = serial.Serial(port, 115200, timeout=0.5)
        except Exception:
            time.sleep(1)   # the port comes back after the reset
    if connection is None:
        return None
    try:
        connection.dtr = False
        connection.rts = True
        time.sleep(0.1)
        connection.rts = False   # reset: the board starts again and prints its WiFi line
    except Exception:
        pass
    text = ""
    while time.time() < deadline:
        try:
            text += connection.read(4096).decode(errors="replace")
        except Exception:   # the port disappears for a moment during the reset
            connection.close()
            time.sleep(1)
            try:
                connection = serial.Serial(port, 115200, timeout=0.5)
            except Exception:
                continue
        match = re.search(r"WiFi connected to .*?IP (\d+\.\d+\.\d+\.\d+)", text)
        if match:
            connection.close()
            return match.group(1)
    connection.close()
    return None


def wait_for_board(board, seconds=120):
    deadline = time.time() + seconds
    time.sleep(5)   # it needs a moment to restart before it can answer
    while time.time() < deadline:
        try:
            board.call("/state", timeout=4)
            return True
        except Exception:
            time.sleep(2)
    return False


def read(folder, name, default):
    path = folder / name
    return json.loads(path.read_text()) if path.exists() else default


def restore(board, folder):
    state = read(folder, "state.json", {})
    names = {d["name"] for d in board_drawings(board)}
    added = 0
    for drawing in read(folder, "drawings_full.json", []):
        if drawing.get("ok", True) is not False and drawing.get("name") and drawing["name"] not in names:
            board.call("/drawing/save", drawing, timeout=30)
            added += 1
    print(f"restored {added} drawing(s)")

    if state.get("panel"):
        panel = dict(state["panel"])
        reply = board.call("/panel", panel)
        board.call("/panel/save", {})
        print("restored panel settings" + (" (reboot needed)" if reply.get("needsReboot") else ""))
        if reply.get("needsReboot"):
            board.call("/reboot", {})
            wait_for_board(board)
    if state.get("schedule"):
        keep = ("enabled", "periods", "offPixel", "offPixelCorner", "timezone")
        board.call("/schedule", {k: v for k, v in state["schedule"].items() if k in keep})
        print("restored schedule")
    settings = state.get("settings")
    if settings:
        board.call("/set", {k: settings[k] for k in ("brightness", "ditherBits") if k in settings})
        print("restored brightness")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--host", default="matrix.local", help="the board (default matrix.local)")
    parser.add_argument("--user", default="")
    parser.add_argument("--password", default="")
    parser.add_argument("--port", help="USB port (default: the only /dev/cu.usbmodem*)")
    parser.add_argument("--ota", action="store_true", help="flash over WiFi")
    parser.add_argument("--host-ip", help="with --ota: this computer's IP, as espota.py -I")
    parser.add_argument("--no-backup", action="store_true")
    parser.add_argument("--keep-name", action="store_true", help="never give the board a new matrixNNNN name (also not a new board)")
    parser.add_argument("--new-name", action="store_true", help="give the board a new matrixNNNN name even if it has one")
    parser.add_argument("--boot-color", "--board-color", dest="boot_color", choices=BOOT_COLORS + ("mixed",),
                        help="the boot screen color for the new id (default: picked at random)")
    parser.add_argument("--set-boot-color", choices=BOOT_COLORS + ("mixed",),
                        help="only change the boot color of the board at --host, no flashing (no restart, shows at the next boot)")
    parser.add_argument("--full-brightness", action="store_true",
                        help="build without the 50 %% hardware ceiling: 100 %% is really the panels' full power (default: 100 %% = half)")
    parser.add_argument("--restore", metavar="FOLDER", help="only put this backup back, no flashing")
    parser.add_argument("--lang", default=page.DEFAULT_LANG, choices=page.languages(),
                        help="language of the web page (default %(default)s); web_page.h is written in it before building")
    args = parser.parse_args()
    board = Board(args.host, args.user, args.password)

    if args.set_boot_color:
        set_boot_color(board, args.set_boot_color)
        return 0

    if args.restore:
        restore(board, Path(args.restore))
        return 0

    folder = ROOT / "backups" / ("backup_" + datetime.now().strftime("%Y%m%d_%H%M"))
    if not args.no_backup:
        try:
            backup(board, folder)
        except Exception as error:
            print(f"BACKUP FAILED ({error}). Nothing flashed. Use --no-backup if the board is new.")
            return 1

    page.write_web_page(args.lang)   # web_page.h in the chosen language (only that one goes onto the board)
    command = ["pio", "run", "-e", ENV + ("_ota" if args.ota else ""), "-t", "upload"]
    environment = None
    if args.full_brightness:
        import os
        environment = dict(os.environ, PLATFORMIO_BUILD_FLAGS="-DPANEL_MASTER_CEILING_PERCENT=100")
        print("building WITHOUT the 50 % brightness ceiling")
    if args.ota:
        command += ["--upload-port", args.host]
        flags = []
        if args.host_ip:
            flags.append("--host_ip=" + args.host_ip)
        if board.password:   # a board with a login wants the same password for OTA
            flags.append("--auth=" + board.password)
        if flags:
            import os
            environment = dict(environment or os.environ, PLATFORMIO_UPLOAD_FLAGS=" ".join(flags))
    else:
        ports = [args.port] if args.port else glob.glob("/dev/cu.usbmodem*")
        if len(ports) != 1:
            print("Say which USB port with --port (found: %s)" % (", ".join(ports) or "none"))
            return 1
        command += ["--upload-port", ports[0]]
    current = current_identity(folder) if not args.no_backup else None
    give_id = not args.keep_name and (args.new_name or not current)
    boot_color = (args.boot_color or pick_boot_color()) if give_id else None
    board_id = new_board_id(boot_color) if give_id else None
    if board_id:
        print(f"new id for this board: matrix{board_id}, boot color {boot_color}")
    elif current:
        print(f"the board keeps its id {current[0]} and boot color {current[1] or '(its own)'}")
    if subprocess.run(command, cwd=ROOT, env=environment).returncode != 0:
        print(f"FLASHING FAILED. The backup is in {folder}.")
        return 1

    if not args.ota:
        ip = ip_from_serial(ports[0])
        if ip:
            print(f"board is up at {ip}")
            board.base = "http://" + ip   # its name may not be args.host (e.g. a board from another project)
    print("waiting for the board ...")
    if not wait_for_board(board):
        print(f"The board did not come back. Put the backup back later with: python3 tools/flash.py --restore {folder}")
        return 1
    if not args.no_backup:
        restore(board, folder)
    if board_id:
        rename(board, board_id, boot_color)
    elif args.boot_color:   # the board keeps its id: only the color
        set_boot_color(board, args.boot_color)
    print("done")
    return 0


if __name__ == "__main__":
    sys.exit(main())
