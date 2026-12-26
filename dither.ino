/* ----------------------------------------------------------------------
   DITHER  -  brightness as real LED power, in the full 0 - 100 % range

   The panels only know a few brightness steps per color channel (64 at bit
   depth 6, 2 at bit depth 1). Protomatter drives those steps with plain
   binary PWM, so step k of n is exactly k / n of the full LED power.
   There is no gamma anywhere, and Protomatter has no separate "hardware
   brightness": dimming means asking for a lower step.

   Here every color is first turned into the LED power it should get:

       power = color value / 255  x  content brightness  x  panel brightness

   That power usually lies between two steps the panel can show. Instead of
   cutting it down to the lower step (which made low brightness settings
   jump or go black), each pixel picks the lower or the upper step by an
   ordered dither pattern. On average the pixels then give exactly the asked
   power, so 1 % brightness really is 1 % of the LED power, 50 % is 50 %,
   and every value in between is reachable.

   Which steps exist (checked in Protomatter 1.7.1, core.c):
     - bit depth 6: green uses all 6 bits; red and blue have only 5 bits
       and are stretched to 6 as (v << 1) | (v >> 4), so their steps are
       0, 2, 4 ... 30, 33, 35 ... 63 (out of 63).
     - bit depth 1 - 5: the lowest bits are simply dropped, every channel
       has 2^depth even steps (at 1 only off and full on).

   Grayscale mode: every pixel is first turned into its gray (luminance)
   and dithered once, as in Noise Fields (GRAYSCALE.md there), with one of
   two palettes:
     - Neutral: the gray is dithered on the red/blue steps, and green gets
       exactly the same LED power on every pixel (the same step, the same
       pattern), so the panel never shows a tint, only true grays, at
       every bit depth.
     - Legacy: the 190 level ladder where the three channels add up to the
       level and may differ by a step. More levels, but the dark end is
       tinted green / blue / cyan (meant as a visual effect).
   Unlike Noise Fields there is no gamma 2.2: a gray is LED power, like
   every color here.

   Dithering off: no dither at all, colors are truncated to the step below
   (grayscale needs the dither, so it is off too).

   Three brightness controls, as in Protest Panel (esp32-rendering skill):
     - Panel brightness (panelBrightness) is the MASTER: hardware dimming in
       the patched Protomatter (setBrightness, hub75.ino), shorter LED on time,
       every color step and the refresh rate stay. No dither involved.
     - Content brightness is the "fake" brightness: it goes into the
       LED power below and is made by the dither.
     - Content bit depth (ditherBits 1 - 6, panel and content, the lower one
       counts, 6 = off): the picture x content brightness is dithered onto
       only 2^bits levels of the FULL LED power per channel, then each level
       onto the panel steps, with the same threshold per pixel (one texture).
       So at 1 bit and 50 %, white is half its pixels fully on, not an
       invisible 31/63 vs 32/63 dither. 100 % stays solid (nothing between).

   Gamma (gammaMode: off, CIE 1931, power law gamma10 / 10, Adafruit = power
   2.8): the color value
   v (0 - 1) first becomes the LED power curve(v), then x brightness, then the
   bit depth reducer and the panel steps. Off keeps the exact linear formula
   of before (bit-identical, checked with a desktop hash of every mode).

   Vignette (vignette): every pixel's color value is first
   scaled by a factor that falls from 1 in the middle of the picture to
   1 - vignette at the middle of its edges (and beyond, in the corners), a
   smooth curve outside the inner half. A map of the factors
   (one byte a pixel, internal RAM) is made again when the settings or the
   height change; with the vignette off nothing of it runs.

   Black floor (blackFloor): a color value above 0 is never black, at least
   the dimmest step of the panel, solid (no dither between black and it).
   For gamma curves without dithering, where dark colors would vanish.

   The dither settings (on/off, mode, palette, pattern, amount, refresh,
   gamma, bit depth) are panel settings, saved once for the device.
------------------------------------------------------------------------- */

#include "settings.h"

/* ---- dither patterns --------------------------------------------------
   Thresholds 0 - 63, same tables as in Noise_Fields (dither.ino there,
   made with its tools/generate_dither_patterns.py).
------------------------------------------------------------------------- */

static const uint8_t bayer4[4 * 4] = {
   0, 33,  8, 42,
  50, 16, 58, 25,
  12, 46,  4, 37,
  63, 29, 54, 21
};

static const uint8_t bayer8[8 * 8] = {
   0, 32,  8, 40,  2, 34, 10, 42,
  48, 16, 56, 24, 50, 18, 58, 26,
  12, 44,  4, 36, 14, 46,  6, 38,
  60, 28, 52, 20, 62, 30, 54, 22,
   3, 35, 11, 43,  1, 33,  9, 41,
  51, 19, 59, 27, 49, 17, 57, 25,
  15, 47,  7, 39, 13, 45,  5, 37,
  63, 31, 55, 23, 61, 29, 53, 21
};

static const uint8_t halftone8[8 * 8] = {
  60, 52, 44, 32, 33, 45, 53, 61,
  54, 34, 24, 16, 17, 25, 35, 55,
  46, 26, 12,  4,  5, 13, 27, 47,
  36, 18,  6,  0,  1,  7, 19, 37,
  38, 20,  8,  2,  3,  9, 21, 39,
  48, 28, 14, 10, 11, 15, 29, 49,
  56, 40, 30, 22, 23, 31, 41, 57,
  62, 58, 50, 42, 43, 51, 59, 63
};

static const uint8_t blueNoise16[16 * 16] = {
  33, 11, 46, 35, 29, 23, 18, 61, 13, 49, 54, 21, 44,  7, 19, 41,
  16, 52, 20, 62,  3, 56, 40, 45,  8, 39, 16, 32, 62, 27, 50,  2,
  43, 28,  7, 41, 13, 33,  6, 26, 21, 59,  1, 40,  6, 15, 36, 59,
   4, 35, 57, 24, 48, 53, 17, 55, 36, 30, 50, 23, 55, 45, 10, 22,
  53, 47, 18,  2, 37, 29, 10, 47,  4, 13, 43,  9, 34, 19, 57, 30,
   7, 13, 27, 61,  8, 44, 22, 62, 40, 20, 60, 27, 52,  1, 25, 39,
  59, 43, 32, 39, 19, 57,  1, 33, 26, 53,  3, 38, 12, 42, 49, 16,
  21,  0, 54, 12, 51, 34, 15, 50,  9, 16, 30, 48, 22, 62,  5, 36,
  52, 47, 24,  5, 25, 42,  6, 56, 44, 35, 58,  6, 17, 32, 11, 29,
   7, 14, 38, 58, 31, 48, 18, 29, 22,  0, 42, 25, 53, 45, 56, 41,
  61, 26, 45, 17, 10, 63,  2, 39, 60, 14, 50, 10, 37,  2, 24, 18,
   3, 34, 52,  1, 40, 23, 35, 12, 51, 31, 20, 28, 61, 14, 31, 49,
  54, 11, 21, 32, 47, 54, 27, 46,  5, 37, 55,  4, 48, 42,  8, 38,
  17, 44, 60,  8, 20,  4, 14, 57, 19,  9, 41, 15, 33, 21, 56, 28,
   5, 36, 26, 42, 58, 38, 31, 43, 24, 59, 46, 25, 58,  0, 12, 46,
  23, 55,  0, 15, 49,  9, 51,  0, 34, 28,  3, 11, 37, 51, 30, 60
};

static const uint8_t halftone4[4 * 4] = {
  50, 16, 21, 54,
  25,  0,  4, 29,
  33,  8, 12, 37,
  58, 42, 46, 63
};

static const uint8_t blueNoise4[4 * 4] = {
  33,  0, 42,  8,
  16, 50, 25, 58,
  46, 12, 37,  4,
  29, 63, 21, 54
};

static const uint8_t blueNoise8[8 * 8] = {
  37, 27, 43, 14, 39,  3, 34, 13,
   4, 54,  9, 60, 30, 55, 25, 62,
  41, 31, 22, 46, 18,  7, 42, 11,
  58, 16, 38,  2, 59, 28, 51, 21,
  48,  8, 56, 47, 33, 15, 35,  1,
  40, 32, 24, 17,  5, 44, 57, 23,
  61, 12, 53, 36, 63, 10, 29,  6,
  19, 50,  0, 26, 49, 20, 52, 45
};

struct DitherPattern {
  const uint8_t* table;
  uint8_t size;   // 4, 8 or 16
};

// Numbered as DitherPatternNumber in settings.h. The numbers are saved in
// /panel.json, so new patterns go at the end; the web interface (app.js)
// lists them in its own order, sorted by type.
static const DitherPattern DITHER_PATTERNS[DITHER_PATTERN_COUNT] = {
  { bayer4, 4 }, { bayer8, 8 }, { halftone8, 8 }, { blueNoise16, 16 },
  { halftone4, 4 }, { blueNoise4, 4 }, { blueNoise8, 8 }
};

/* ---- the steps the panel can show ------------------------------------ */

static uint32_t stepsStamp = 0;     // +1 when setupDitherSteps() ran (tables are rebuilt)

static ChannelSteps redBlueSteps;   // 5 bit fields
static ChannelSteps greenSteps;     // 6 bit field

static void buildSteps(ChannelSteps& steps, uint8_t fieldBits, uint8_t bitDepth) {
  if (bitDepth >= 6 && fieldBits == 5) {
    // stretched to 6 bits by Protomatter: v -> (v << 1) | (v >> 4)
    steps.count = 32;
    for (uint8_t v = 0; v < 32; v++) {
      uint8_t sixBit = (v << 1) | (v >> 4);
      steps.power[v] = (uint16_t)((sixBit * 65535UL + 31) / 63);
      steps.field[v] = v;
    }
    return;
  }
  uint8_t depth = min(bitDepth, fieldBits);
  uint8_t highestStep = (1 << depth) - 1;
  steps.count = highestStep + 1;
  for (uint8_t k = 0; k <= highestStep; k++) {
    steps.power[k] = (uint16_t)((k * 65535UL + highestStep / 2) / highestStep);
    steps.field[k] = k << (fieldBits - depth);   // Protomatter drops these low bits again
  }
}

// Called by setupHub75() with the bit depth the panels really run at (a
// changed bit depth setting only counts after the reboot).
void setupDitherSteps(uint8_t runningBitDepth) {
  buildSteps(redBlueSteps, 5, runningBitDepth);
  buildSteps(greenSteps, 6, runningBitDepth);
  buildLegacyGrayscalePalette();
  stepsStamp++;
}

/* ---- gamma curve -------------------------------------------------------
   curve[i] = LED power 0 - 65535 for the color value i / 1024. With gamma off
   powerAt() keeps the exact linear formula, so nothing changes.
------------------------------------------------------------------------- */
static uint16_t curve[1025];
static uint8_t curveMode = GAMMA_OFF, curveValue = 22, curveFloor = 0;
static uint32_t curveStamp = 0;     // +1 whenever the curve changed: tables are rebuilt
static uint8_t contentBits = DITHER_BITS_MAX;   // see updateDitherFrame()

static void buildCurve(uint8_t mode, uint8_t gamma10) {
  for (int i = 0; i <= 1024; i++) {
    float x = i / 1024.0f, y = x;
    if (mode == GAMMA_CIE1931) {
      float lightness = 100.0f * x;   // 0 - 100 -> relative luminance
      y = lightness <= 8.0f ? lightness / 902.3f : powf((lightness + 16.0f) / 116.0f, 3.0f);
    } else if (mode == GAMMA_POWER) {
      y = powf(x, gamma10 / 10.0f);
    } else if (mode == GAMMA_ADAFRUIT) {
      y = powf(x, 2.8f);
    }
    curve[i] = (uint16_t)(y * 65535.0f + 0.5f);
  }
}

// LED power 0 - 65535 of the color value num / den (0 - 1) at a brightness 0 - 10000
static inline uint32_t powerAt(uint32_t num, uint32_t den, uint32_t brightness) {
  if (curveMode == GAMMA_OFF) return (uint32_t)(((uint64_t)num * brightness * 65535 + (uint64_t)den * 5000) / ((uint64_t)den * 10000));
  uint32_t scaled = num * 1024, i = scaled / den, frac = scaled % den;
  uint32_t a = curve[i], b = curve[i < 1024 ? i + 1 : 1024];
  uint32_t v = a + (uint32_t)(((int32_t)b - (int32_t)a) * (int64_t)frac / (int64_t)den);
  return (uint32_t)(((uint64_t)v * brightness + 5000) / 10000);
}

/* ---- brightness ------------------------------------------------------ */

// Content brightness 0 - 10000 (= 0 - 100.00 %). The panel brightness is the
// master and dims in hardware (hub75.ino); at 0 the panel stays dark.
uint32_t combinedBrightness() {
  return panelSettings.panelBrightness ? (uint32_t)visualSettings.brightness * 100 : 0;
}

// The two panel steps around an LED power (0 - 65535), and how far (0 - 63)
// the power lies from the lower one towards the upper one.
static DitherChannel channelForPower(const ChannelSteps& steps, uint32_t power) {
  uint8_t lower = steps.count - 1;
  while (lower > 0 && steps.power[lower] > power) lower--;

  DitherChannel channel;
  channel.low = steps.field[lower];
  if (lower == steps.count - 1) {
    channel.high = channel.low;
    channel.fraction = 0;
  } else {
    channel.high = steps.field[lower + 1];
    uint32_t stepSize = steps.power[lower + 1] - steps.power[lower];
    channel.fraction = (uint8_t)((power - steps.power[lower]) * 64 / stepSize);   // 0 - 63
  }
  return channel;
}

// Black floor: a channel that would show black on some or all pixels becomes
// the dimmest step on every pixel. Only for color values above 0.
static inline void floorChannel(DitherChannel& channel, const ChannelSteps& steps, uint8_t value, uint32_t brightness) {
  if (!curveFloor || value == 0 || brightness == 0 || channel.low != steps.field[0] || steps.count < 2) return;
  channel.low = channel.high = steps.field[1];
  channel.fraction = 0;
}

static DitherChannel channelFor(const ChannelSteps& steps, uint8_t value, uint32_t brightness) {
  DitherChannel channel = channelForPower(steps, powerAt(value, 255, brightness));
  floorChannel(channel, steps, value, brightness);
  return channel;
}

// Dithering off = plain color, truncated to the panel (as in Noise Fields).
bool ditherIsGrayscale() {
  return panelSettings.ditherEnabled && panelSettings.ditherMode == DITHER_MODE_GRAYSCALE;
}

// Luminance 0 - 255 (Rec. 601 weights).
uint8_t grayOf(uint8_t red, uint8_t green, uint8_t blue) {
  return (uint8_t)((red * 77 + green * 150 + blue * 29 + 128) >> 8);
}

// The green channel with exactly the LED power of a red/blue channel: the
// same two steps (a 5 bit red/blue field v shows as the 6 bit value
// (v << 1) | (v >> 4), at bit depth 1 - 5 Protomatter drops the extra low
// bit again) and the same fraction, so the dither picks the same step too.
static DitherChannel greenLike(const DitherChannel& redBlue) {
  DitherChannel green;
  green.low = (redBlue.low << 1) | (redBlue.low >> 4);
  green.high = (redBlue.high << 1) | (redBlue.high >> 4);
  green.fraction = redBlue.fraction;
  return green;
}

// One color, ready for ditheredPixel() (the schedule's pulse pixel). No bit
// depth reducer here.
DitherColor ditherColorFor(uint8_t red, uint8_t green, uint8_t blue, uint32_t brightness) {
  DitherColor color;
  if (ditherIsGrayscale()) {
    color.red = color.blue = channelFor(redBlueSteps, grayOf(red, green, blue), brightness);
    color.green = greenLike(color.red);
    return color;
  }
  color.red = channelFor(redBlueSteps, red, brightness);
  color.green = channelFor(greenSteps, green, brightness);
  color.blue = channelFor(redBlueSteps, blue, brightness);
  return color;
}

/* ---- the legacy grayscale palette ------------------------------------ */

// Same as Noise Fields (grayscale.ino, buildLegacyPalette): level L of
// 0 - 189 is the RGB565 word whose shown 6 bit channels add up to L
// (r6 + g6 + b6 = L), red and blue as Protomatter stretches them at bit
// depth 6. Found by trying every red and blue; green does the fine steps.
// The most accurate sum wins, on a tie the one with the channels closest
// together. Kept identical to Noise Fields, tint and all: that tint at the
// dark end is what this palette is chosen for. Below bit depth 6 Protomatter
// drops the low bits of these words and the tint drifts.
const uint16_t LEGACY_LEVELS = 190;
static uint16_t lumToWord[LEGACY_LEVELS];

static inline uint8_t expand5to6(uint8_t v) {
  return (uint8_t)((v << 1) | (v >> 4));
}

// Called once at boot (a few ms); the table never changes.
void buildLegacyGrayscalePalette() {
  for (int level = 0; level < LEGACY_LEVELS; level++) {
    uint16_t bestWord = 0;
    float bestError = 1e9f;
    int bestSpread = 255;

    for (uint8_t r5 = 0; r5 < 32; r5++) {
      uint8_t r6 = expand5to6(r5);
      for (uint8_t b5 = 0; b5 < 32; b5++) {
        uint8_t b6 = expand5to6(b5);

        // the green level that lands the sum on the level
        int g6 = (int)((float)level - r6 - b6 + 0.5f);
        if (g6 < 0 || g6 > 63) continue;

        float error = fabsf((float)(r6 + g6 + b6) - (float)level);
        int spread = max(max(r6, (uint8_t)g6), b6) - min(min(r6, (uint8_t)g6), b6);

        // accuracy first, then neutrality
        if (error < bestError - 0.001f || (error < bestError + 0.001f && spread < bestSpread)) {
          bestError = error;
          bestSpread = spread;
          bestWord = (uint16_t)((r5 << 11) | (g6 << 5) | b5);
        }
      }
    }
    lumToWord[level] = bestWord;
  }
}

// A level of the legacy ladder in 64ths (gray / 255 through the gamma curve
// x brightness / 10000 x 189 x 64). Linear in LED power like the rest of
// Matrix: gray 255 at full brightness is level 189 (white).
static inline uint32_t legacyScaled(uint32_t gray, uint32_t brightness) {
  const uint32_t top = LEGACY_LEVELS - 1;
  uint32_t scaled = curveMode == GAMMA_OFF
    ? (uint32_t)(((uint64_t)gray * brightness * top * 64 + 1275000) / 2550000)
    : (uint32_t)(((uint64_t)powerAt(gray, 255, 10000) * brightness * top * 64 + 65535ull * 5000) / (65535ull * 10000));
  if (curveFloor && gray && brightness && scaled < 64) scaled = 64;   // black floor: level 1, solid
  return scaled;
}

static LegacyGray legacyAt(uint32_t scaled) {
  const uint16_t topLevel = LEGACY_LEVELS - 1;
  uint16_t level = min((uint16_t)(scaled >> 6), topLevel);
  LegacyGray gray;
  gray.low = lumToWord[level];
  gray.high = lumToWord[min((uint16_t)(level + 1), topLevel)];
  gray.fraction = (level == topLevel) ? 0 : (uint8_t)(scaled & 63);
  return gray;
}

/* ---- the pattern of the current frame -------------------------------- */

static uint8_t thresholds[16][16];
static uint8_t patternMask = 7;
static uint8_t offsetX = 0, offsetY = 0;
static uint32_t ditherVersion = 0;

// Rebuilds the thresholds when a dither setting changed or, with a moving
// pattern, when it is time to move it. Returns true when the picture on the
// panel needs to be drawn again.
bool updateDitherFrame() {
  static bool isBuilt = false;
  static uint8_t builtPattern, builtAmount, builtEnabled, builtMode, builtPalette, builtSkip;
  static uint32_t builtStep;

  // gamma curve and content bit depth: other tables, the same thresholds
  bool tablesChanged = false;
  uint8_t gammaMode = min(panelSettings.gammaMode, (uint8_t)GAMMA_ADAFRUIT);
  uint8_t floorOn = panelSettings.blackFloor ? 1 : 0;
  if (gammaMode != curveMode || (gammaMode == GAMMA_POWER && panelSettings.gamma10 != curveValue)
      || floorOn != curveFloor || !curveStamp) {
    curveMode = gammaMode;
    curveValue = panelSettings.gamma10;
    curveFloor = floorOn;
    buildCurve(curveMode, curveValue);
    curveStamp++;
    tablesChanged = true;
  }
  uint8_t bits = constrain(min(panelSettings.ditherBits, visualSettings.ditherBits), (uint8_t)1, DITHER_BITS_MAX);
  if (bits != contentBits) {
    contentBits = bits;
    tablesChanged = true;
  }

  uint8_t enabled = panelSettings.ditherEnabled ? 1 : 0;
  uint8_t patternNumber = min(panelSettings.ditherPattern, (uint8_t)(DITHER_PATTERN_COUNT - 1));
  uint8_t amount = min(panelSettings.ditherAmount, (uint8_t)100);
  uint32_t step = 0;   // refresh off = the pattern stands still
  if (enabled && panelSettings.ditherRefreshEnabled && amount > 0) {
    step = millis() / DITHER_FRAME_MS / max(panelSettings.ditherRefreshFrames, (uint8_t)1);
  }
  // these change no thresholds, but the picture must be drawn again
  uint8_t mode = panelSettings.ditherMode;
  uint8_t palette = panelSettings.grayscalePalette;
  uint8_t skip = panelSettings.skipPixels;   // a still picture (a drawing) must show the new spacing
  uint16_t vignette = panelSettings.vignette;   // the same for the vignette
  static uint16_t builtVignette = 0;
  uint32_t vary = colorVaryKey();   // and for the color variation
  static uint32_t builtVary = 0;
  if (isBuilt && patternNumber == builtPattern && amount == builtAmount && step == builtStep
      && enabled == builtEnabled && mode == builtMode && palette == builtPalette && skip == builtSkip
      && vignette == builtVignette && vary == builtVary) {
    if (tablesChanged) ditherVersion++;
    return tablesChanged;
  }

  const DitherPattern& pattern = DITHER_PATTERNS[patternNumber];
  patternMask = pattern.size - 1;
  // different steps on each axis, so the frames are not just diagonal shifts
  offsetX = step & patternMask;
  offsetY = (step * 3) & patternMask;

  // amount 100 = the full pattern, 0 = every threshold in the middle,
  // which is plain rounding to the nearest step (no dither)
  // dithering off: every threshold 63, the fraction (0 - 63) never reaches
  // it, so each channel stays on the step below = plain truncation
  const int middle = 32;
  for (uint8_t row = 0; row < pattern.size; row++) {
    for (uint8_t column = 0; column < pattern.size; column++) {
      int threshold = pattern.table[row * pattern.size + column];
      thresholds[row][column] = enabled ? (uint8_t)(middle + (threshold - middle) * amount / 100) : 63;
    }
  }

  isBuilt = true;
  builtPattern = patternNumber;
  builtAmount = amount;
  builtStep = step;
  builtEnabled = enabled;
  builtMode = mode;
  builtPalette = palette;
  builtSkip = skip;
  builtVignette = vignette;
  builtVary = vary;
  ditherVersion++;
  return true;
}

// Changes every time the pattern changes (a still picture is presented again).
uint32_t currentDitherVersion() { return ditherVersion; }

static inline uint8_t thresholdAt(int x, int y) {
  return thresholds[(y + offsetY) & patternMask][(x + offsetX) & patternMask];
}

uint16_t ditheredPixel(const DitherColor& color, int x, int y) {
  uint8_t threshold = thresholdAt(x, y);
  uint8_t red = color.red.fraction > threshold ? color.red.high : color.red.low;
  uint8_t green = color.green.fraction > threshold ? color.green.high : color.green.low;
  uint8_t blue = color.blue.fraction > threshold ? color.blue.high : color.blue.low;
  return (uint16_t)((red << 11) | (green << 5) | blue);
}

/* ---- picture -> panel ------------------------------------------------- */

// With the content bit depth reduced, stage one picks one of the two coarse
// levels around the value (f1 = 0 - 63 towards the upper one), stage two
// dithers that level's LED power onto the panel steps.
// (ReducedChannel / ReducedLegacy in settings.h)

// One entry per 8-bit value (color) or per gray (grayscale), built again only
// when the brightness, the kind of dither, the bit depths or the curve changed.
// 3.5 KB in internal RAM (read for every pixel). The kinds share the same place: only one
// is in use, and another kind builds its tables again (ditherPictureTo()).
static union DitherTables {
  struct { DitherChannel redBlue[256], green[256]; };         // kind 0, 1 (green = greenLike in 1)
  LegacyGray legacy[256];                                     // kind 2
  struct { ReducedChannel redRedBlue[256], redGreen[256]; };  // kind 3, 4
  ReducedLegacy redLegacy[256];                               // kind 5
  DitherTables() {}   // a static one starts as zeros, buildTables() fills it
} tables;
static uint32_t tablesBrightness = 0xFFFFFFFF, tablesCurve = 0, tablesSteps = 0;
static int tablesKind = -1;

// value / 255 placed on a grid of n1 + 1 levels of the full LED power
static inline void coarse(uint32_t power, uint32_t n1, uint32_t& level, uint8_t& f1) {
  uint32_t position = power * n1;
  level = position / 65535;
  f1 = (uint8_t)((position % 65535) * 64 / 65535);
  if (level >= n1) { level = n1; f1 = 0; }
}
static inline uint32_t gridPower(uint32_t level, uint32_t n1) { return (uint32_t)(((uint64_t)level * 65535 + n1 / 2) / n1); }

static void fillReduced(ReducedChannel& entry, const ChannelSteps& steps, uint8_t value, uint32_t brightness, uint32_t n1) {
  uint32_t level;
  coarse(powerAt(value, 255, brightness), n1, level, entry.f1);
  entry.c[0] = channelForPower(steps, gridPower(level, n1));
  entry.c[1] = channelForPower(steps, gridPower(min(level + 1, n1), n1));
  if (curveFloor && value && brightness && entry.c[0].low == steps.field[0]) {   // black floor
    floorChannel(entry.c[0], steps, value, brightness);
    floorChannel(entry.c[1], steps, value, brightness);
  }
}

static void buildTables(int kind, uint32_t brightness) {
  uint32_t n1 = (1u << contentBits) - 1;
  const uint32_t top = LEGACY_LEVELS - 1;
  for (int value = 0; value < 256; value++) {
    switch (kind) {
      case 0:
        tables.redBlue[value] = channelFor(redBlueSteps, value, brightness);
        tables.green[value] = channelFor(greenSteps, value, brightness);
        break;
      case 1:
        tables.redBlue[value] = channelFor(redBlueSteps, value, brightness);
        tables.green[value] = greenLike(tables.redBlue[value]);
        break;
      case 2:
        tables.legacy[value] = legacyAt(legacyScaled(value, brightness));
        break;
      case 3:
        fillReduced(tables.redRedBlue[value], redBlueSteps, value, brightness, n1);
        fillReduced(tables.redGreen[value], greenSteps, value, brightness, n1);
        break;
      case 4:
        fillReduced(tables.redRedBlue[value], redBlueSteps, value, brightness, n1);
        break;
      default: {
        ReducedLegacy& entry = tables.redLegacy[value];
        uint32_t level;
        coarse(powerAt(value, 255, brightness), n1, level, entry.f1);
        uint32_t low = (level * top * 64 + n1 / 2) / n1, high = (min(level + 1, n1) * top * 64 + n1 / 2) / n1;
        if (curveFloor && value && brightness && low < 64) {   // black floor: level 1, solid
          low = max(low, (uint32_t)64);
          high = max(high, (uint32_t)64);
        }
        entry.g[0] = legacyAt(low);
        entry.g[1] = legacyAt(high);
      }
    }
  }
}

static inline uint8_t pick(const DitherChannel& channel, uint8_t threshold) {
  return channel.fraction > threshold ? channel.high : channel.low;
}

/* ---- vignette --------------------------------------------------------- */
static uint8_t* vignetteMap = nullptr;     // MATRIX_WIDTH x vignetteHeight, factor 0 - 255 (255 = 1)
static int vignetteHeight = 0;
static uint16_t vignetteBuilt = 0xFFFF;

// the map for this height, or nullptr when the vignette is off
static const uint8_t* vignetteFor(int height) {
  uint8_t amount = min(panelSettings.vignette, (uint8_t)100);
  if (!amount || height <= 0) return nullptr;
  uint16_t key = amount;
  if (vignetteMap && height == vignetteHeight && key == vignetteBuilt) return vignetteMap;
  if (!vignetteMap || height > vignetteHeight) {
    free(vignetteMap);
    vignetteMap = (uint8_t*)heap_caps_malloc((size_t)MATRIX_WIDTH * height, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (!vignetteMap) vignetteMap = (uint8_t*)malloc((size_t)MATRIX_WIDTH * height);
    if (!vignetteMap) { vignetteHeight = 0; return nullptr; }
  }
  vignetteHeight = height;
  vignetteBuilt = key;
  float inner = 0.45f, strength = amount / 100.0f;
  for (int y = 0; y < height; y++) {
    float ny = (y + 0.5f) / height * 2 - 1;
    for (int x = 0; x < MATRIX_WIDTH; x++) {
      float nx = (x + 0.5f) / MATRIX_WIDTH * 2 - 1;
      float dist = min(1.0f, sqrtf(nx * nx + ny * ny));   // 1 at the middle of the edges and beyond
      float v = dist <= inner ? 0 : (dist - inner) / (1 - inner);
      v = v * v * (3 - 2 * v);   // smooth
      vignetteMap[y * MATRIX_WIDTH + x] = (uint8_t)lroundf(255 * (1 - strength * v));
    }
  }
  return vignetteMap;
}

// K = kind, fixed per call so the pixel loop has no mode branch.
// V = with vignette: the color values are scaled by the map first.
template <int K, bool V>
static void ditherRows(const uint8_t* rgb, int pictureWidth, int height, uint16_t* buffer, int skipEvery, const uint8_t* vmap) {
  // Skip pixels: only every n-th LED is drawn, the others stay black. Each row
  // starts the count n / 2 further on, so the lit LEDs spread evenly (n = 2: a
  // checkerboard, 4: one LED in four).
  int rowShift = max(skipEvery / 2, 1);
  for (int y = 0; y < height; y++) {
    const uint8_t* c = rgb + (size_t)y * pictureWidth * 3;
    const uint8_t* thresholdRow = thresholds[(y + offsetY) & patternMask];
    const uint8_t* vrow = V ? vmap + (size_t)y * MATRIX_WIDTH : nullptr;
    int count = skipEvery > 1 ? (y * rowShift) % skipEvery : 0;   // 0 = this LED is drawn
    uint8_t scaled[3];
    for (int x = 0; x < MATRIX_WIDTH; x++, c += 3) {
      if (skipEvery > 1) {
        bool black = count != 0;
        if (++count == skipEvery) count = 0;
        if (black) { *buffer++ = 0; continue; }
      }
      uint8_t t = thresholdRow[(x + offsetX) & patternMask];
      const uint8_t* p = c;   // the color, with the vignette: scaled
      if (V) {
        uint32_t f = vrow[x] + 1;   // 1 - 256
        scaled[0] = (uint8_t)((c[0] * f) >> 8); scaled[1] = (uint8_t)((c[1] * f) >> 8); scaled[2] = (uint8_t)((c[2] * f) >> 8);
        p = scaled;
      }
      if (K == 0) {
        *buffer++ = (uint16_t)((pick(tables.redBlue[p[0]], t) << 11) | (pick(tables.green[p[1]], t) << 5) | pick(tables.redBlue[p[2]], t));
      } else if (K == 1) {
        uint8_t gray = grayOf(p[0], p[1], p[2]);
        uint8_t redBlue = pick(tables.redBlue[gray], t);
        *buffer++ = (uint16_t)((redBlue << 11) | (pick(tables.green[gray], t) << 5) | redBlue);
      } else if (K == 2) {
        const LegacyGray& gray = tables.legacy[grayOf(p[0], p[1], p[2])];
        *buffer++ = gray.fraction > t ? gray.high : gray.low;
      } else if (K == 3) {
        const ReducedChannel& r = tables.redRedBlue[p[0]];
        const ReducedChannel& g = tables.redGreen[p[1]];
        const ReducedChannel& b = tables.redRedBlue[p[2]];
        *buffer++ = (uint16_t)((pick(r.c[r.f1 > t], t) << 11) | (pick(g.c[g.f1 > t], t) << 5) | pick(b.c[b.f1 > t], t));
      } else if (K == 4) {
        const ReducedChannel& e = tables.redRedBlue[grayOf(p[0], p[1], p[2])];
        const DitherChannel& channel = e.c[e.f1 > t];
        uint8_t redBlue = pick(channel, t);
        *buffer++ = (uint16_t)((redBlue << 11) | (pick(greenLike(channel), t) << 5) | redBlue);
      } else {
        const ReducedLegacy& e = tables.redLegacy[grayOf(p[0], p[1], p[2])];
        const LegacyGray& gray = e.g[e.f1 > t];
        *buffer++ = gray.fraction > t ? gray.high : gray.low;
      }
    }
  }
}

// An RGB picture (pictureWidth wide, 3 bytes a pixel) onto the panel
// buffer (MATRIX_WIDTH wide), every pixel dithered to the LED power it should
// get at the content brightness (0 - 10000).
void ditherPicture(const uint8_t* rgb, int pictureWidth, int height, uint16_t* buffer, int skipEvery, uint32_t brightness) {
  int kind = ditherIsGrayscale() ? (panelSettings.grayscalePalette == GRAYSCALE_PALETTE_LEGACY ? 2 : 1) : 0;
  if (contentBits < DITHER_BITS_MAX) kind += 3;
  if (brightness != tablesBrightness || kind != tablesKind || curveStamp != tablesCurve || stepsStamp != tablesSteps) {
    buildTables(kind, brightness);
    tablesBrightness = brightness;
    tablesKind = kind;
    tablesCurve = curveStamp;
    tablesSteps = stepsStamp;
  }
  const uint8_t* vmap = vignetteFor(height);
  if (vmap) {
    switch (kind) {
      case 0: ditherRows<0, true>(rgb, pictureWidth, height, buffer, skipEvery, vmap); break;
      case 1: ditherRows<1, true>(rgb, pictureWidth, height, buffer, skipEvery, vmap); break;
      case 2: ditherRows<2, true>(rgb, pictureWidth, height, buffer, skipEvery, vmap); break;
      case 3: ditherRows<3, true>(rgb, pictureWidth, height, buffer, skipEvery, vmap); break;
      case 4: ditherRows<4, true>(rgb, pictureWidth, height, buffer, skipEvery, vmap); break;
      default: ditherRows<5, true>(rgb, pictureWidth, height, buffer, skipEvery, vmap); break;
    }
    return;
  }
  switch (kind) {
    case 0: ditherRows<0, false>(rgb, pictureWidth, height, buffer, skipEvery, nullptr); break;
    case 1: ditherRows<1, false>(rgb, pictureWidth, height, buffer, skipEvery, nullptr); break;
    case 2: ditherRows<2, false>(rgb, pictureWidth, height, buffer, skipEvery, nullptr); break;
    case 3: ditherRows<3, false>(rgb, pictureWidth, height, buffer, skipEvery, nullptr); break;
    case 4: ditherRows<4, false>(rgb, pictureWidth, height, buffer, skipEvery, nullptr); break;
    default: ditherRows<5, false>(rgb, pictureWidth, height, buffer, skipEvery, nullptr); break;
  }
}
