/* ----------------------------------------------------------------------
   Pixel fonts for the boot screen: the boot screen name (hub75.ino) and the
   web server's font checks. The glyph data is pixel_fonts_more.h (made by
   tools/make_fonts.py); the page's Text tool gets the same fonts as /fonts.js.
------------------------------------------------------------------------- */
#include <string>
#include "pixel_fonts.h"
#include "pixel_fonts_more.h"

// a font name -> a lower case key without spaces or dashes
static std::string fontKey(const std::string& name) {
  std::string key;
  for (char c : name) {
    if (c >= 'A' && c <= 'Z') key += (char)(c + 32);
    else if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) key += c;
  }
  return key;
}

// the glyph of a letter ('?' when the font does not have it)
static const PixelGlyph& pixelGlyph(const PixelFont& font, int letter) {
  const PixelGlyph& glyph = font.glyphs[letter - 32];
  if (glyph.advance == 0 && glyph.w == 0 && letter != 32) return font.glyphs['?' - 32];
  return glyph;
}

/* ---- the pixel fonts of the boot screen (hub75.ino) ---- */
// index: pixelFontIndex(), 1 ... (0 = the built-in fonts: not here)

// a font name -> 1 ... ; 0 = default / builtin, -1 = unknown
int pixelFontIndex(const char* name) {
  std::string key = fontKey(name);
  if (key == "default" || key == "builtin") return 0;
  for (int i = 0; i < PIXEL_FONT_COUNT; i++) if (key == PIXEL_FONTS[i]->name) return i + 1;
  return -1;
}

static const PixelFont* outsideFont(int index) {
  return index >= 1 && index <= PIXEL_FONT_COUNT ? PIXEL_FONTS[index - 1] : nullptr;
}

static int outsideLetter(char c) {
  int letter = (unsigned char)c;
  return letter < 32 ? '?' : letter;
}

int pixelFontLineHeight(int index) {
  const PixelFont* font = outsideFont(index);
  return font ? font->lineHeight : 0;
}

int pixelFontTextWidth(int index, const char* text, int length) {
  const PixelFont* font = outsideFont(index);
  if (!font) return 0;
  int width = 0;
  for (int i = 0; text[i] && (length < 0 || i < length); i++) width += pixelGlyph(*font, outsideLetter(text[i])).advance;
  return width;
}

void pixelFontDraw(int index, const char* text, int length, int x, int top, void (*plot)(int x, int y)) {
  const PixelFont* font = outsideFont(index);
  if (!font) return;
  int baseline = top + font->ascent;
  for (int i = 0; text[i] && (length < 0 || i < length); i++) {
    const PixelGlyph& glyph = pixelGlyph(*font, outsideLetter(text[i]));
    const uint8_t* bits = font->bitmap + glyph.offset;
    int bit = 0;
    for (int r = 0; r < glyph.h; r++) {
      for (int c = 0; c < glyph.w; c++, bit++) {
        if (bits[bit >> 3] & (0x80 >> (bit & 7))) plot(x + glyph.xo + c, baseline + glyph.yo + r);
      }
    }
    x += glyph.advance;
  }
}
