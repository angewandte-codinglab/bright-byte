#!/usr/bin/env python3
"""Packs web/index.html, web/style.css + theme.css + themes.css + extras.css + wordmark.css + pixels.css and
web/i18n.js + app.js + pixel_editor.js into web_page.h (PROGMEM strings served by web_server.ino),
plus PAGE_FONTS (/fonts.js): the pixel fonts for the Text tool, and PAGE_LICENSES (/licenses):
LICENSE + THIRD_PARTY_LICENSES as plain text, so a flashed board carries its license notices.

Run after editing anything in web/:
python3 tools/build_web_page.py              English (the default)
python3 tools/build_web_page.py --lang de    German
Only the chosen language goes onto the board: web/lang/<lang>.js (the
translations, PAGE_TEXT), English needs none. tools/flash.py --lang does this
before it builds the firmware.
web_page.h is committed (in English), so the Arduino IDE needs no extra step.
"""
import re
from pathlib import Path

root = Path(__file__).resolve().parent.parent
web = root / "web"

def read(name):
    return (web / name).read_text(encoding="utf-8")

# ---- pixel fonts for the Text tool of the pixel editor -----------------
# The pixel fonts of the board (boot screen name too), read from
# pixel_fonts_builtin.h (the built-in 5x7 and 3x5) and pixel_fonts_more.h. The page
# loads them (/fonts.js) only when the Text tool is used. Per font: the glyph
# bitmaps (row by row, MSB first, each glyph on a new byte) and 7 bytes per
# glyph, Latin-1 0x20 - 0xFF: offset (2, little end), w, h, advance, xo, yo
# (signed), both base64.

# The name the page shows for a font, where it may not be the font's own: an OFL font with a Reserved Font Name
# becomes a Modified Version when it is rasterised, and a Modified Version may not be shown under that name
# (tools/fonts-src/LICENSE-PixelFonts.txt). The key (name) stays, so saved settings and drawings keep working.
FONT_LABELS = {"pressstart": "arcade 8x8", "terminus": "console 16 bold"}

def pixel_fonts_js():
    import base64, json
    small = (root / "pixel_fonts_builtin.h").read_text(encoding="utf-8")
    more = (root / "pixel_fonts_more.h").read_text(encoding="utf-8")
    def rows_of(name):
        block = re.search(r"static const uint8_t " + name + r"\[95\]\[\d+\] = \{(.*?)\n\};", small, re.S).group(1)
        return [[int(v, 0) for v in re.findall(r"0x[0-9a-fA-F]+|\d+", row)] for row in re.findall(r"\{([^}]*)\}", block)]
    def pack(glyph_bits):   # [(w, h, advance, xo, yo, [rows of 0/1]) ...] for 0x20 - 0xFF
        bits, table = bytearray(), bytearray()
        for w, h, advance, xo, yo, rows in glyph_bits:
            offset = len(bits)
            flat = [b for row in rows for b in row]
            for i in range(0, len(flat), 8):
                byte = 0
                for j, b in enumerate(flat[i:i + 8]): byte |= b << (7 - j)
                bits.append(byte)
            table += bytes([offset & 255, offset >> 8, w, h, advance, xo & 255, yo & 255])
        return bits, table
    fonts = []
    def add(name, line_height, ascent, descent, bits, table):
        fonts.append({"name": name, "label": FONT_LABELS.get(name, name), "lineHeight": line_height, "ascent": ascent, "descent": descent,
                      "bits": base64.b64encode(bytes(bits)).decode(), "glyphs": base64.b64encode(bytes(table)).decode()})
    empty = (0, 0, 0, 0, 0, [])
    # 5x7: 5 columns, bit 0 = top row, rows 0 - 6 above the baseline, row 7 for tails
    glyphs = [(5, 8, 6, 0, -7, [[(col >> r) & 1 for col in cols] for r in range(8)]) for cols in rows_of("FONT_5X7")]
    add("5x7", 8, 7, 1, *pack(glyphs + [empty] * (224 - 95)))
    # 3x5: advance, then 6 rows, bit 2 = left column, rows 0 - 4 above the baseline
    glyphs = [(3, 6, g[0], 0, -5, [[(row >> (2 - c)) & 1 for c in range(3)] for row in g[1:7]]) for g in rows_of("FONT_3X5")]
    add("3x5", 6, 5, 1, *pack(glyphs + [empty] * (224 - 95)))
    order = re.search(r"PIXEL_FONTS\[\] = \{([^}]*)\}", more).group(1).replace("&", "").replace(" ", "").split(",")
    for var in order:
        name, line_height, ascent, descent = re.search(
            r"static const PixelFont " + var + r' = \{"(\w+)", \w+, \w+, (\d+), (\d+), (\d+)\}', more).groups()
        bits = bytes(int(v, 16) for v in re.findall(r"0x[0-9a-fA-F]+",
            re.search(r"static const uint8_t " + var + r"_bits\[\] = \{(.*?)\};", more, re.S).group(1)))
        table = bytearray()
        for g in re.findall(r"\{(-?\d+),(-?\d+),(-?\d+),(-?\d+),(-?\d+),(-?\d+)\}",
                            re.search(r"static const PixelGlyph " + var + r"_glyphs\[\] = \{(.*?)\n\};", more, re.S).group(1)):
            offset, w, h, advance, xo, yo = (int(v) for v in g)
            table += bytes([offset & 255, offset >> 8, w, h, advance, xo & 255, yo & 255])
        assert len(table) == 224 * 7, var
        add(name, int(line_height), int(ascent), int(descent), bits, table)
    return "window.PIXEL_FONTS = " + json.dumps(fonts, separators=(",", ":")) + ";\n"

# LICENSE and THIRD_PARTY_LICENSES, served by the board as /licenses (text/plain), behind a short
# notice with the copyright and where the source code is (AGPL-3.0, section 13)
SOURCE_URL = "https://github.com/angewandte-codinglab/bright-byte"

def licenses_text():
    rule = "\n\n" + "#" * 78 + "\n\n"
    header = ("bright-byte\n"
              "Copyright (C) 2026 Coding Lab, Universität für angewandte Kunst Wien\n"
              "and the bright-byte contributors\n"
              "Initiated and conceived by Jonas Bohatsch\n\n"
              "This program is free software: you can redistribute it and/or modify it under the terms of the\n"
              "GNU Affero General Public License as published by the Free Software Foundation, either version 3\n"
              "of the License, or (at your option) any later version. It comes WITHOUT ANY WARRANTY.\n\n"
              "Source code: %s\n"
              "The full license text follows, then the licenses of the libraries and fonts in this firmware.\n") % SOURCE_URL
    return header + rule + (root / "LICENSE").read_text(encoding="utf-8").rstrip("\n") + rule + \
           (root / "THIRD_PARTY_LICENSES").read_text(encoding="utf-8")

# what the board serves: / (PAGE_HTML), /style.css, /app.js, /fonts.js, /licenses
# (also used by tools/serve_page.py, the local test server)
DEFAULT_LANG = "en"

def languages():
    return [DEFAULT_LANG] + sorted(f.stem for f in (web / "lang").glob("*.js"))

# the language of the page, in front of web/i18n.js: PAGE_LANG and PAGE_TEXT (English: empty)
def language_js(lang):
    if lang not in languages():
        raise ValueError("unknown language %r (known: %s)" % (lang, ", ".join(languages())))
    text = read("lang/" + lang + ".js") if lang != DEFAULT_LANG else "const PAGE_TEXT = {};\n"
    return "const PAGE_LANG = %r;\n" % lang + text

def page_parts(lang=DEFAULT_LANG):
    return {
        "PAGE_HTML": read("index.html").replace("<html lang='en'>", "<html lang='%s'>" % lang, 1),
        "PAGE_CSS": read("style.css") + "\n" + read("theme.css") + "\n" + read("themes.css") + "\n" + read("extras.css") + "\n" + read("wordmark.css") + "\n" + read("pixels.css"),
        "PAGE_JS": language_js(lang) + "\n" + read("i18n.js") + "\n" + read("app.js") + "\n" + read("pixel_editor.js"),
        "PAGE_FONTS": pixel_fonts_js(),
        "PAGE_LICENSES": licenses_text(),
    }

# text the board itself draws on the panels (the built-in 5x7 font), per language
BOARD_WAITING_TEXT = {"en": "waiting for pixels", "de": "Warte auf Pixel"}

def write_web_page(lang=DEFAULT_LANG):
    parts = page_parts(lang)
    out = ["// GENERATED by tools/build_web_page.py from the files in web/ (language: %s). Do not edit by hand." % lang,
           "#pragma once", "#include <pgmspace.h>",
           '#define BOARD_WAITING_TEXT "%s"' % BOARD_WAITING_TEXT.get(lang, BOARD_WAITING_TEXT["en"]), ""]
    for name, text in parts.items():
        assert ')rawliteral"' not in text
        out.append(f'const char {name}[] PROGMEM = R"rawliteral({text})rawliteral";')
        out.append("")
    (root / "web_page.h").write_text("\n".join(out), encoding="utf-8")
    print("web_page.h written (%s):" % lang, {k: len(v) for k, v in parts.items()})


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Pack web/ into web_page.h.")
    parser.add_argument("--lang", default=DEFAULT_LANG, choices=languages(), help="language of the page (default %(default)s)")
    write_web_page(parser.parse_args().lang)
