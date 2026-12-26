# bright-byte

bright-byte is a pixel paint project for LED panels, driven by a microcontroller. You draw in your browser and the picture appears on the panels in nearly realtime. No cables needed! (Except for powering the board…) Designed as a tool to explore the aesthetics and materiality of LED screens and pixel art. 

![The pixel editor in the web page](media/sorbet.png)

## Hardware & software requirements

**Hardware**
* **Board:** Adafruit MatrixPortal ESP32-S3
* **Panels:** 1 - 10 HUB75 LED panels, 64 x 32 pixels each, though other resolutions should work too but need changes in `hub75.ino`. So far tested only on common P4 HUB75 panels (64 x 32, 1/16 scan).
* **Power:**
  * **USB-C** to the MatrixPortal works, also from a **power bank**. USB cannot deliver full brightness in every case: a lot of the panels lit up bright (e.g. full white) draws more than USB gives, and the board can brown out (reset).
  * **5 V power supply, 4 - 6 A:** for full brightness without brown-outs.

**Software**
* **Drawing:** a current web browser (computer, tablet or phone) on the same WiFi as the board, or on the board's own WiFi (see below). Nothing to install.
* **Building and flashing:** PlatformIO (or the Arduino IDE, see below) and Python 3 for the tools in `tools/`.

## Where is what
| File | |
|---|---|
| `web/pixel_editor.js`, `web/pixels.css`, `pixel_image.ino` | the pixel editor: all drawing happens in the browser, the board gets the finished picture and keeps saved drawings |
| `pixel_stream.cpp`, `pixel_playback.ino` | the live stream (WebSocket, port 81) and the playback on the board |
| `settings.h` | every setting with default, min and max |
| `hub75.ino` | pins, panel setup, boot screen |
| `dither.ino` | brightness -> LED power, dithered |
| `schedule.ino`, `motion.ino` | schedule + NTP clock, the motion pen |
| `web_server.ino`, `web/`, `web_page.h` | web interface (edit `web/`, then `python3 tools/build_web_page.py`) |
| `storage.ino`, `settings_json.ino`, `last_content.ino` | settings and drawings in flash, the last drawing after a reboot |

## Build & upload
**Without installing anything:** update a board over USB from the browser with the **[bright-byte flasher](https://angewandte-codinglab.github.io/bright-byte/)** (Chrome, Edge or Opera on a computer). Drawings, settings, WiFi and the board's id stay on the board. To build the firmware yourself:

1. `cp secrets.h.example secrets.h` and enter your WiFi (`secrets.h` is not in git).
2. First upload over USB: `pio run -e matrixportal_esp32s3 -t upload`
3. After that over WiFi: `python3 tools/flash.py --ota --host-ip <this computer's IP>` (backs up the drawings and settings first, flashes, puts them back; `--no-backup` for a new board, `--restore <folder>`). A board keeps its id (`matrixNNNN`), boot color and drawings over every flash; only a board without an id gets a new random one (kept in `tools/board_ids.json`, `--new-name` forces one). The web page is English; `--lang de` flashes it in German (only that language is stored on the board, translations in `web/lang/de.js`; `tools/serve_page.py --lang de` shows it locally).

The patched Protomatter is part of the project (`lib/Adafruit_Protomatter`), so it builds on any computer without extra setup. In the Arduino IDE open `Matrix.ino`, board *Adafruit MatrixPortal ESP32-S3*, *USB CDC On Boot: Enabled*, *PSRAM: OPI PSRAM*, install Adafruit GFX, Adafruit BusIO and ArduinoJson 7, and copy `lib/Adafruit_Protomatter` into your Arduino `libraries` folder (not the stock Protomatter).

### Updating from the browser (flasher/)
`flasher/` is a small website that updates a board over USB without installing anything: plug the board in, open the page in Chrome, Edge or Opera on a computer, *connect board*, *update firmware*. It uses Web Serial and esptool-js, writes bootloader, partition table, otadata and app, never the storage area with the drawings, settings, WiFi, id and boot color: it reads the board's partition table first and refuses a firmware that would move the storage, cuts empty padding of merged images before the storage, copies the storage before the update (compared with the board's own MD5) and checks its MD5 after it (if it differs, the copy is written back). A WiFi compiled in with `secrets.h` is not in a release: enter it in the board's web page first, or flash your own `firmware.bin`. The copy can also be saved as a backup file and written back later. Afterwards the page listens on USB for the board's address. Themes: sorbet (bright) and candy (dark).

1. `python3 tools/build_flasher.py` builds the firmware once per page language with a public `secrets.h` (no WiFi networks: the board opens its own network and the WiFi is entered in its web page) and puts it with `flasher/firmware/manifest.json` (your `secrets.h` and `web_page.h` are put back afterwards). `flasher/firmware/` is not in git.
2. It is hosted on GitHub Pages at https://angewandte-codinglab.github.io/bright-byte/: `.github/workflows/flasher-pages.yml` builds the firmware and publishes the folder on every push to `main` (except changes to Markdown and `media/` only). Any other HTTPS static host works too (Web Serial needs HTTPS). Test locally: `python3 -m http.server -d flasher 8000`, then http://localhost:8000. `?mock` (or opening `index.html` from disk) runs the page against a pretend board.

A board that does not start or does not show up: `flasher/unbrick.html` (also linked on the page) is the recovery guide. It starts from what you see (not listed, update stopped, restarts, no WiFi, unreadable storage) and explains how to start the bootloader by hand and how to use esptool, with a backup of the storage first. Questions: codinglab@uni-ak.ac.at

Without a release on the site, *own file* flashes a `firmware.bin` from `.pio/build/matrixportal_esp32s3/` (or a merged image).

### Testing the web page locally
`python3 tools/serve_page.py --board matrix3479.local`, then open http://localhost:8000 (without `--board`: drawing, tools and layers work, the board's parts give an error). When it is right: `python3 tools/build_web_page.py` and flash.

If no known WiFi can be joined the board opens its own WPA2 network named by its id (e.g. `3479`, password `matrix3479`) -> http://192.168.4.1.

## Settings

The settings of the board have their own page, `/settings`: WiFi, name and login, the look of the page, image, dithering, panels, schedule and motion sensor. The wheel on the pixel editor page keeps theme and WiFi.

The board keeps up to 8 WiFi networks entered on the page or over USB, newest first, then those of `secrets.h`. Per network you choose whether its name and the IP are shown while the board starts. Saved passwords can be replaced, never read, and the names of `secrets.h` networks are not listed on the page. A board that had one network saved keeps it. The **Display** module next to the editor has brightness, bit depth, black floor and **vary colors** (hue, saturation and brightness stray a little from pixel to pixel, only on the panels).

## Settings over USB (locked out?)
Plug the board in, open `tools/usb_settings.html` in Chrome or Edge and press *Connect*: add, edit or forget WiFi networks, switch the board's own WiFi back on, switch the web login off, rename, restart. Without the page: a serial monitor at 115200 baud takes one JSON command per line (`{"cmd":"status"}`, see `usb_console.ino`). Passwords can be set over USB, never read.

## Security
* The page is plain `http`: a WiFi password typed there can be read by someone who listens on that network (on the board's own WiFi: someone who knows its password). On a network you do not trust, add it over USB instead.
* The board never sends a saved WiFi password back. It is stored unencrypted on the board: whoever has the board and a cable can read the flash.
* On a known WiFi the page asks for no login: everyone on that network can change settings.
* The board refuses requests that come from other web sites open in your browser.

## Pixel editor

The **Pixels** area draws pixel by pixel on a picture as big as the panels (64 x 32 per panel). Every change goes to the panels right away over the live stream (only what changed is sent). Brightness, dithering and the schedule work on the drawing.

### Tools

Brush sizes go from 1 to 16 px, square or round. Every tool keeps its own size (Pencil and Line start at 1 px). Mirror left-right and top-bottom works for brushes and shapes. With a selection active, every brush only paints inside it.

| Tool | Key | What it does |
|---|---|---|
| Pencil | B | Freehand pixels |
| Spray | A | Gaussian spray with radius and flow |
| Line | L | Straight line, Shift snaps to 45 degrees |
| Rectangle | R | Outline or filled, Shift = square |
| Ellipse | O | Outline or filled, Shift = circle |
| Text | K | Click where it goes and type: the text appears right on the picture, with a cursor (Enter = new line, Esc or a click outside keeps it). Pixel fonts 5x7, 3x5 and more, size 1-8x, letter spacing, left / center / right. Click a written text to change it. The fonts are loaded from the board (`/fonts.js`) the first time Text is used |
| Select / cut | M | Cut, copy, paste, clear, cut to a new layer |
| Move | V | The selection or the whole layer. Wrap around the edges, arrow keys move by 1 px |
| Rotate | T | Drag a rectangle, then drag to turn it. Shift = 15 degree steps, arrow keys = 1 degree. Sharp or smooth. Turning again before Apply starts from the original pixels, so they do not wear down |
| Scale | S | Drag a rectangle, then drag: right / down = bigger, Shift keeps the proportions. Set width x height, or 50 / 200 / 300 % |
| Distort | W | Push, twirl, bulge, pinch, scatter. Works like liquify, so slow moves add up |
| Eraser | E | Makes pixels empty (black) |
| Pick color | I | Takes a color from the picture |

### Colors

- Front and back color. A right click draws with the back color. X swaps them.
- *Vary the color a little* (Pencil, Spray, Line, Rectangle, Ellipse, Text, with a solid color): every pixel gets a slightly different saturation and brightness, +-1 to 20 % (5 % to start), so a solid area looks less flat. Black stays black, white and grays only get lighter / darker.
- A palette made for LEDs, and the last used colors (keys 1-0 pick from the palette).
- Undo / redo, 80 steps.

### Layers

- Up to 16 layers, each with an eye (show / hide) and an opacity.
- **Drag the grip** at the left of a layer to move it up or down.
- Buttons: new, copy, merge down, clear, delete. Double click a layer to rename it.
- **Last to layer** (Ctrl + Shift + J) moves what was drawn in the last step, and in the seconds before it (20 by default, adjustable), to a layer of its own. On that layer, Ctrl + Shift + Z takes away its oldest step again.
- Paste on a new layer: Ctrl + Shift + V.
- Empty pixels are black on the panels (an LED that is off).

### Saving and files

| | |
|---|---|
| **Browser** | The drawing is kept in the browser (localStorage) by itself |
| **Save / Open** | An untitled drawing gets a name to start with (adjective, noun and the day, e.g. "Sunny Comet 3011" on 30 November). Keeps the drawing on the board as `/drawings/<n>.json` (up to 32 drawings, 160 KB each). Layers are packed as runs of equal pixels, so pixel art stays small. Any browser can open it. If saving fails (too big, no connection, board full) the page says so and offers a file download instead |
| **Download .json** | The drawing with all its layers |
| **Download .png** | 1 pixel = 1 LED, or 10x bigger. A small window asks whether black pixels become see-through and sets the opacity |
| **Download .svg** | The picture, or every layer as its own group with visibility and opacity (for Inkscape, Illustrator, a laser cutter). Black pixels are left out, so they are see-through |
| **Open file** | Takes such a .json, or a picture (.png, .gif, .jpg ...) that becomes a new layer, scaled down to fit |

### Keyboard shortcuts

| Keys | |
|---|---|
| B A L R O K | Pencil, Spray, Line, Rectangle, Ellipse, Text |
| M V T S W E I | Select, Move, Rotate, Scale, Distort, Eraser, Pick color |
| `[` `]` | Brush size |
| X | Swap front and back color |
| 1 - 0 | Palette colors |
| Ctrl + Z / Shift + Z / Y | Undo / redo |
| Ctrl + S | Save |
| Ctrl + A / D / X / C / V | Select all / deselect / cut / copy / paste |
| Delete, Esc | Clear selection, cancel |

## Credits

bright-byte was initiated and conceived by Jonas Bohatsch and is developed at the Coding Lab of the
Universität für angewandte Kunst Wien.

## License

SPDX-License-Identifier: AGPL-3.0-or-later

Copyright (C) 2026 Coding Lab, Universität für angewandte Kunst Wien and the bright-byte contributors

bright-byte is free and open source software under the
[GNU Affero General Public License, version 3 or later](LICENSE) (AGPL-3.0-or-later). Summary of the main terms:

- **Use:** bright-byte may be used for any purpose, including commercial and institutional use, without permission or
  fees.
- **Modification and distribution:** modified versions may be distributed under the AGPL-3.0-or-later, together with
  their complete source code.
- **Network use:** whoever runs a modified version that others use over a network (for example a board in an
  exhibition or a server for shared panels) must offer these users the modified source code (AGPL section 13). The
  web page links to the source under Settings > Licenses; this link has to point to the modified code.
- **Distribution of boards or firmware files**, whether sold or free of charge: the recipient receives the license
  texts and the complete source code or a link to it, and must be able to install modified firmware on the board
  (AGPL section 6). Every board serves LICENSE and THIRD_PARTY_LICENSES at `http://<board>/licenses`; details are in
  [THIRD_PARTY_LICENSES](THIRD_PARTY_LICENSES), section 5.

This summary does not replace the license text; only the license text is legally binding.

### Third-party parts

The AGPL covers only the code written for bright-byte. Everything else keeps its own license, listed in
[THIRD_PARTY_LICENSES](THIRD_PARTY_LICENSES):

- **In this repository:** the libraries (BSD, MIT) and the pixel fonts (BSD, MIT, SIL OFL 1.1, public domain / CC0).
  The font data stays under the font licenses; the AGPL does not reach it. Two OFL fonts have a Reserved Font Name and
  are shown under another name on the page: Press Start 2P as "arcade 8x8", Terminus Font as "console 16 bold".
- **In the built firmware:** additionally the Arduino core for the ESP32 (LGPL-2.1) and ESP-IDF (Apache 2.0). Both are
  downloaded when you build and are not part of this repository. The LGPL asks that whoever gets a firmware can rebuild
  it with a changed core; the complete AGPL source code of bright-byte makes that possible.

All of these licenses can be combined with the AGPL-3.0.

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

Created and maintained with the help of agentic ai coding tools.
