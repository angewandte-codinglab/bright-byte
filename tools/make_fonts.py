#!/usr/bin/env python3
"""Pixel fonts for the Text tool and the boot screen: rasterised into pixel_fonts_more.h (Latin-1, 0x20-0xFF, 0x80 = Euro).

    python3 tools/make_fonts.py          # regenerates pixel_fonts_more.h from tools/fonts-src/
    python3 tools/make_fonts.py 7 "Wide"  # also prints an ASCII preview of every font (argument 1 is unused)

Classic + signage kits of the bitmap-fonts catalogue (same set as Protest Panel). BDF files are taken as they are;
outline pixel fonts are rendered ONCE at their native pixel size without any smoothing. Glyphs a font does not have
are left out (no .notdef boxes). The page enlarges the fonts by whole-number factors, so every pixel stays a
crisp square. Licenses: tools/fonts-src/LICENSE-*.txt (IBM CGA / VGA are CC BY-SA 4.0, Topaz is GPL with font
exception: see README).
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "tools" / "fonts-src"
OUT_MORE = ROOT / "pixel_fonts_more.h"
FIRST, LAST = 0x20, 0xFF
THRESH = 110
# Fonts in this order. Name = C++ identifier prefix.
# (prefix, file, bitmap threshold; thin serifs need a lower one)
# Pixel fonts. Classic + signage kits of the bitmap-fonts catalogue, Latin-1 only.
# (prefix, file, how):
#   number      outline pixel font, rendered without smoothing at this ppem (one design pixel = one screen pixel)
#   "bdf"       a real bitmap font (BDF), taken as is
#   "bedstead"  the 5x9 SAA5050 teletext bitmaps from bedstead.c, character-rounded to 10x18 like the chip does
#   ("dots", n) rendered at ppem n, then every pixel becomes a lit dot with a dark pixel right and below (LED board)
PIXEL_FAMILIES = [
    # (font name, file, how)
    ("pressstart", "PressStart2P-Regular.ttf", 8),     # Press Start 2P (arcade, signage)
    ("silkscreen", "Silkscreen-Regular.ttf", 8),       # Silkscreen (classic)
    ("fixed9x18b", "9x18B.bdf", "bdf"),                # misc-fixed 9x18 bold (signage)
    ("jacquard12", "Jacquard12-Regular.ttf", 21),      # Jacquard 12 (signage)
    ("tomthumb", "tom-thumb.bdf", "bdf"),              # Tom Thumb 4x6 (classic)
    ("ibmvga", "PxPlus_IBM_VGA_9x16.ttf", 16),         # IBM VGA 9x16 (classic)
    ("terminus", "ter-u16b.bdf", "bdf"),               # Terminus 16 bold (classic)
    ("fixed6x13", "6x13.bdf", "bdf"),                  # misc-fixed 6x13 (classic, xterm "fixed")
    ("fixed6x13b", "6x13B.bdf", "bdf"),                # misc-fixed 6x13 bold (signage)
    ("fixed7x13b", "7x13B.bdf", "bdf"),                # misc-fixed 7x13 bold (signage)
    ("spleen", "spleen-8x16.bdf", "bdf"),              # Spleen 8x16 (signage)
    ("ibmcga", "PxPlus_IBM_CGA.ttf", 8),               # IBM CGA 8x8 (signage)
    ("topaz", "Topaz_a1200.ttf", 16),                  # Amiga Topaz (classic; tall pixels, stored 8x16)
    ("unifont", "unifont-latin1.bdf", "bdf"),          # GNU Unifont 8x16 (classic)
    ("bedstead", "bedstead.c", "bedstead"),            # Bedstead / SAA5050 teletext (classic)
    ("vt323", "VT323-Regular.ttf", 25),                # VT323 (classic, DEC terminal)
    ("bitcount", "BitcountGridSingle.ttf", 10),        # Bitcount Grid Single (signage)
    ("jacquard24", "Jacquard24-Regular.ttf", 43),      # Jacquard 24 (classic)
    ("doto", "Doto.ttf", ("dots", 10)),                # Doto (signage: dot-matrix board)
]
# Characters kept in the trimmed families: ASCII, Euro, and the Latin-1 letters + a few symbols. Others are left out
# (empty glyph, zero advance).
KEEP_MORE = (set(range(0x20, 0x7F)) | {0x80, 0xA0, 0xA1, 0xA7, 0xA9, 0xAB, 0xB0, 0xB2, 0xB3, 0xB5, 0xBB, 0xBF}
             | set(range(0xC0, 0x100)))


def codepoint(c):
    return 0x20AC if c == 0x80 else c


def pixel_size_for_cap(cap, ttf=None):
    lo, hi = 4.0, 400.0
    for _ in range(40):
        mid = (lo + hi) / 2
        f = ImageFont.truetype(str(ttf), size=mid)
        b = f.getbbox("H", anchor="ls")
        if (b[3] - b[1]) < cap:
            lo = mid
        else:
            hi = mid
    return hi


def is_missing(font, ch):
    """True if the font has no glyph for ch (FreeType would draw the .notdef box instead)."""
    notdef = "\U0010FFFD"  # private use, in no font here
    m, n = font.getmask(ch, mode="1"), font.getmask(notdef, mode="1")
    return m.size == n.size and bytes(m) == bytes(n) and font.getlength(ch) == font.getlength(notdef)


def render_glyph(font, ch, pad, thresh=None, mono=False):
    if ch != " " and is_missing(font, ch):
        return None, 0
    adv = int(round(font.getlength(ch)))
    if ch == " " or not font.getmask(ch).getbbox():
        return None, adv
    size = int(font.size * 3) + 2 * pad
    img = Image.new("L", (size, size), 0)
    base = (pad, int(font.size * 2))
    d = ImageDraw.Draw(img)
    if mono:
        d.fontmode = "1"  # no antialiasing: a pixel font keeps its hard edges
    d.text(base, ch, font=font, fill=255, anchor="ls")
    t = THRESH if thresh is None else thresh
    img = img.point(lambda v: 255 if v >= t else 0)
    bb = img.getbbox()
    if not bb:
        return None, adv
    crop = img.crop(bb)
    return (crop, bb[0] - base[0], bb[1] - base[1]), adv


def build(cap, ttf, keep=None, thresh=None, native=None):
    """native: render a pixel font at exactly this pixel size, no smoothing; `cap` is then ignored (measured)."""
    px = native if native else pixel_size_for_cap(cap, ttf)
    font = ImageFont.truetype(str(ttf), size=px)
    if native:
        top = font.getbbox("H", anchor="ls")[1]
        cap = -top
    glyphs, bits, y_adv = [], [], 0
    for c in range(FIRST, LAST + 1):
        if (0x7F <= c <= 0x9F and c != 0x80) or (keep is not None and c not in keep):
            g, adv = None, 0
        else:
            g, adv = render_glyph(font, chr(codepoint(c)), 4, thresh, mono=bool(native))
        off = len(bits) // 8
        if g is None:
            glyphs.append((0, 0, 0, min(adv, 255), 0, 0))
            continue
        crop, xo, yo = g
        w, h = crop.size
        data = crop.load()
        start_bits = len(bits)
        # GFX stores glyph bitmaps back-to-back; each glyph starts on a byte boundary here
        for y in range(h):
            for x in range(w):
                bits.append(1 if data[x, y] else 0)
        while len(bits) % 8:
            bits.append(0)
        glyphs.append((start_bits // 8, w, h, min(adv, 255), xo, yo))
        y_adv = max(y_adv, h)
    asc, desc = font.getmetrics()
    y_adv = (asc + desc if native else int(round((asc + desc) * 0.92))) if y_adv else cap
    raw = bytearray()
    for i in range(0, len(bits), 8):
        v = 0
        for b in bits[i:i + 8]:
            v = (v << 1) | b
        raw.append(v)
    return cap, raw, glyphs, y_adv


def pack(glyph_imgs, cap, y_adv):
    """glyph_imgs: {code 0x20..0xFF: (PIL '1'/'L' image or None, xo, yo, adv)} -> build() tuple."""
    glyphs, bits = [], []
    for c in range(FIRST, LAST + 1):
        g = glyph_imgs.get(c)
        if g is None:
            glyphs.append((0, 0, 0, 0, 0, 0))
            continue
        img, xo, yo, adv = g
        bb = img.getbbox() if img is not None else None
        if not bb:
            glyphs.append((0, 0, 0, min(adv, 255), 0, 0))
            continue
        crop = img.crop(bb)
        w, h = crop.size
        data = crop.load()
        start = len(bits)
        for y in range(h):
            for x in range(w):
                bits.append(1 if data[x, y] else 0)
        while len(bits) % 8:
            bits.append(0)
        glyphs.append((start // 8, w, h, min(adv, 255), xo + bb[0], yo + bb[1]))
    raw = bytearray()
    for i in range(0, len(bits), 8):
        v = 0
        for b in bits[i:i + 8]:
            v = (v << 1) | b
        raw.append(v)
    return cap, raw, glyphs, y_adv


def build_bdf(path):
    """A BDF bitmap font, Latin-1 code points (0x80 = Euro)."""
    glyphs, cur, rows, line_h, ascent, descent = {}, None, None, None, None, None
    for line in open(path, encoding="latin-1"):
        p = line.split()
        if not p:
            continue
        k = p[0]
        if k == "FONTBOUNDINGBOX": line_h = int(p[2])
        elif k == "FONT_ASCENT": ascent = int(p[1])
        elif k == "FONT_DESCENT": descent = int(p[1])
        elif k == "STARTCHAR": cur = {}
        elif k == "ENCODING": cur["cp"] = int(p[-1])
        elif k == "DWIDTH": cur["dw"] = int(p[1])
        elif k == "BBX": cur["bbx"] = tuple(map(int, p[1:5]))
        elif k == "BITMAP": rows = []
        elif k == "ENDCHAR":
            cur["rows"] = rows
            rows = None
            glyphs[cur["cp"]] = cur
        elif rows is not None:
            rows.append(int(k, 16))
    if ascent is not None and descent is not None:
        line_h = ascent + descent
    out = {}
    for c in range(FIRST, LAST + 1):
        g = glyphs.get(codepoint(c))
        if g is None or (0x7F <= c <= 0x9F and c != 0x80):
            continue
        w, h, ox, oy = g["bbx"]
        img = Image.new("1", (max(w, 1), max(h, 1)), 0)
        px = img.load()
        nbytes = (w + 7) // 8
        for y, bitsrow in enumerate(g["rows"][:h]):
            for x in range(w):
                if bitsrow & (1 << (nbytes * 8 - 1 - x)):
                    px[x, y] = 1
        out[c] = (img, ox, -(oy + h), g["dw"])
    hb = glyphs[ord("H")]["bbx"]
    return pack(out, hb[1] + hb[3], line_h)


def build_bedstead(path):
    """Bedstead (SAA5050 teletext): 5x9 bitmaps in bedstead.c, doubled to 10x18 with the chip's character rounding:
    where two pixels touch only diagonally, the corner between them is filled with one half-size pixel each side."""
    import re
    pat = re.compile(r"\{\{([0-7,\s]+)\},\s*0x([0-9a-fA-F]+),")
    src = {}
    for m in pat.finditer(Path(path).read_text(encoding="latin-1")):
        rows = [int(v, 8) for v in m.group(1).replace(" ", "").split(",") if v]
        src.setdefault(int(m.group(2), 16), rows)  # first glyph of a code point = the standard form
    out = {}
    for c in range(FIRST, LAST + 1):
        rows = src.get(codepoint(c))
        if rows is None or (0x7F <= c <= 0x9F and c != 0x80):
            continue
        on = lambda x, y: 0 <= x < 5 and 0 <= y < 9 and bool(rows[y] & (1 << (4 - x)))
        img = Image.new("1", (10, 18), 0)
        px = img.load()
        for y in range(9):
            for x in range(5):
                if on(x, y):
                    for dx in (0, 1):
                        for dy in (0, 1):
                            px[2 * x + dx, 2 * y + dy] = 1
        for y in range(8):
            for x in range(-1, 5):
                a, b, cc, d = on(x, y), on(x + 1, y), on(x, y + 1), on(x + 1, y + 1)
                if b and cc and not a and not d:      # . #  /  # .
                    for X, Y in ((2 * x + 1, 2 * y + 1), (2 * x + 2, 2 * y + 2)):
                        if 0 <= X < 10: px[X, Y] = 1
                if a and d and not b and not cc:      # # .  /  . #
                    for X, Y in ((2 * x + 2, 2 * y + 1), (2 * x + 1, 2 * y + 2)):
                        if 0 <= X < 10: px[X, Y] = 1
        out[c] = (img, 0, -14, 12)  # rows 0..6 sit above the baseline (7 x 2 px)
    return pack(out, 14, 20)


def build_dots(ttf, ppem):
    """Every design pixel of the font at `ppem` becomes one lit LED with a dark one right of and below it."""
    cap, raw, glyphs, y_adv = build(0, ttf, None, None, native=ppem)
    out = {}
    for i, (off, w, h, adv, xo, yo) in enumerate(glyphs):
        c = FIRST + i
        if not w:
            if adv:
                out[c] = (None, 0, 0, adv * 2)
            continue
        img = Image.new("1", (2 * w, 2 * h), 0)
        px = img.load()
        for y in range(h):
            for x in range(w):
                bit = off * 8 + y * w + x
                if raw[bit // 8] & (0x80 >> (bit % 8)):
                    px[2 * x, 2 * y] = 1
        out[c] = (img, 2 * xo, 2 * yo, 2 * adv)
    return pack(out, 2 * cap - 1, 2 * y_adv)


def build_pixel(file, how):
    if how == "bdf":
        return build_bdf(SRC / file)
    if how == "bedstead":
        return build_bedstead(SRC / file)
    if isinstance(how, tuple) and how[0] == "dots":
        return build_dots(SRC / file, how[1])
    return build(0, SRC / file, None, None, native=how)


def preview(fonts, cap, text):
    for c, raw, glyphs, _ in fonts:
        if c != cap:
            continue
        x_cur, rows = 0, {}
        for ch in text:
            code = ord(ch) if ord(ch) != 0x20AC else 0x80
            off, w, h, adv, xo, yo = glyphs[code - FIRST]
            for y in range(h):
                for x in range(w):
                    bit = off * 8 + y * w + x
                    # glyph rows are not byte-aligned in GFX format: bit stream, per glyph start on byte
                    if raw[bit // 8] & (0x80 >> (bit % 8)):
                        rows.setdefault(yo + y, {})[x_cur + xo + x] = 1
            x_cur += adv
        for y in range(min(rows), max(rows) + 1):
            print("".join("#" if rows.get(y, {}).get(x) else "." for x in range(x_cur)))



def metrics(raw, glyphs):
    """Ascent above and descent below the baseline over the ASCII glyphs (pixels)."""
    up = down = 0
    for i, (off, w, h, adv, xo, yo) in enumerate(glyphs):
        if not w or not 0x21 <= FIRST + i <= 0x7E:
            continue
        up = max(up, -yo)
        down = max(down, yo + h)
    return up, down


def emit_more(pixels):
    out = ["// Generated by tools/make_fonts.py. Do not edit.",
           "// Pixel fonts for the Text tool and the boot screen: Latin-1 (0x20 - 0xFF), 0x80 = Euro sign. Licenses: tools/fonts-src/LICENSE-*.txt",
           "// Glyph bitmaps: w * h bits, row by row, MSB first, each glyph starts on a byte.",
           "#pragma once", "#include <stdint.h>", "",
           "struct PixelGlyph { uint16_t offset; uint8_t w, h, advance; int8_t xo, yo; };   // xo / yo: from the pen / baseline",
           "struct PixelFont { const char* name; const uint8_t* bitmap; const PixelGlyph* glyphs; uint8_t lineHeight, ascent, descent; };",
           ""]
    total = 0
    for name, (cap, raw, glyphs, y_adv) in pixels:
        n = "Px_" + name
        out.append(f"static const uint8_t {n}_bits[] = {{")
        for i in range(0, len(raw), 16):
            out.append("  " + ",".join(f"0x{b:02X}" for b in raw[i:i + 16]) + ",")
        if not raw:
            out.append("  0")
        out.append("};")
        out.append(f"static const PixelGlyph {n}_glyphs[] = {{")
        for g in glyphs:
            out.append("  {%d,%d,%d,%d,%d,%d}," % g)
        out.append("};")
        up, down = metrics(raw, glyphs)
        out.append(f'static const PixelFont {n} = {{"{name}", {n}_bits, {n}_glyphs, {y_adv}, {up}, {down}}};')
        out.append("")
        total += len(raw) + len(glyphs) * 8
    out.append("// font number 1 ... PIXEL_FONT_COUNT (0 = the built-in 3x5 / 5x7 fonts)")
    out.append("static const PixelFont* const PIXEL_FONTS[] = {" + ", ".join("&Px_" + n for n, _ in pixels) + "};")
    out.append(f"static const int PIXEL_FONT_COUNT = {len(pixels)};")
    OUT_MORE.write_text("\n".join(out) + "\n")
    print("wrote", OUT_MORE, f"({total / 1024:.1f} KiB in flash)")


if __name__ == "__main__":
    pixels = [(name, build_pixel(f, how)) for name, f, how in PIXEL_FAMILIES]
    emit_more(pixels)
    for name, (cap, raw, g, yadv) in pixels:
        up, down = metrics(raw, g)
        print(f"  {name:12s} {(len(raw) + len(g) * 8) / 1024:5.1f} KiB, cap {cap}px, ascent {up}, descent {down}, line {yadv}px")
