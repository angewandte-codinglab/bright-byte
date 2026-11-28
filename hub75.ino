/* ----------------------------------------------------------------------
   HUB75 panel setup (Adafruit Protomatter)

   Same wiring and setup as the Noise_Fields project: Adafruit MatrixPortal
   ESP32-S3 driving 64x32 panels that are stacked vertically.
   If you use another ESP32 board, change the pin numbers below.

   The number of panels, the layout, the bit depth and the brightness come
   from panelSettings (see settings.h) and are set in the web interface.
------------------------------------------------------------------------- */

#include <Adafruit_Protomatter.h>
#include <Fonts/TomThumb.h>   // 3x5 letters for the boot status (an IP fits in 64 px)
#include "settings.h"
#include "web_page.h"          // BOARD_WAITING_TEXT: the "waiting for pixels" words in the flashed language
#include "pixel_fonts.h"          // the pixel fonts for Settings > Boot font
#include "boot_defaults.h"        // the boot screen's timing and colors (tools/boot_admin.py)

// --- pins of the MatrixPortal ESP32-S3 ---
const uint8_t RGB_PINS[] = { 42, 41, 40, 38, 39, 37 };
const uint8_t ADDRESS_PINS[] = { 45, 36, 48, 35, 21 };
const uint8_t CLOCK_PIN = 2;
const uint8_t LATCH_PIN = 47;
const uint8_t OUTPUT_ENABLE_PIN = 14;

const uint8_t ADDRESS_LINE_COUNT = 4;   // 64x32 panels are 1/16 scan = 4 address lines
const uint8_t MIN_BIT_DEPTH = 1;   // 1 = each channel off / full, the dither makes the rest
const uint8_t MAX_BIT_DEPTH = 6;

// The matrix is created after the saved settings are loaded, because the
// panel count decides how big it is.
Adafruit_Protomatter* matrix = nullptr;

// Starts the panels with the saved settings. When Protomatter cannot start (not enough RAM / DMA
// memory, e.g. 8-10 panels at 6 bit with double buffering), safer settings are tried in RAM, step by
// step: single buffer, then fewer bits, then fewer panels. The saved file stays as it was, so
// the page can show the problem and the student can change the values back.
bool panelFellBack = false;

static bool startMatrix() {
  // Stacking several panels: negative = serpentine, positive = progressive
  int8_t tileArgument = 1;
  if (panelSettings.panelCount > 1) {
    int8_t direction = (panelSettings.panelLayout < 0) ? -1 : 1;
    tileArgument = direction * (int8_t)panelSettings.panelCount;
  }

  uint8_t bitDepth = constrain(panelSettings.bitDepth, MIN_BIT_DEPTH, MAX_BIT_DEPTH);

  matrix = new Adafruit_Protomatter(
    MATRIX_WIDTH, bitDepth,
    1, const_cast<uint8_t*>(RGB_PINS),
    ADDRESS_LINE_COUNT, const_cast<uint8_t*>(ADDRESS_PINS),
    CLOCK_PIN, LATCH_PIN, OUTPUT_ENABLE_PIN,
    panelSettings.doubleBuffer != 0,   // double buffered: draw in the background, then show()
    tileArgument);

  setupDitherSteps(bitDepth);   // the steps the panels can show at this bit depth
  updateDitherFrame();          // dither pattern ready before the first picture

  ProtomatterStatus status = matrix->begin();
  if (status == PROTOMATTER_OK) {
    updateMasterBrightness();   // the panel brightness (the boot screen then sets its own 60 %)
    Serial.printf("[OK] HUB75: %d panel(s), %dx%d px, %d-bit color, %s buffer\n",
                  panelSettings.panelCount, matrix->width(), matrix->height(), bitDepth,
                  panelSettings.doubleBuffer ? "double" : "single");
    return true;
  }
  Serial.printf("[FAIL] HUB75 could not start (status %d)\n", (int)status);
  delete matrix;     // never leave a half started driver behind: every `if (!matrix)` guard relies on this
  matrix = nullptr;
  return false;
}

bool setupHub75() {
  if (startMatrix()) return true;
  // the next safer step, until one starts
  while (panelSettings.doubleBuffer || panelSettings.bitDepth > MIN_BIT_DEPTH || panelSettings.panelCount > 1) {
    if (panelSettings.doubleBuffer) panelSettings.doubleBuffer = 0;
    else if (panelSettings.bitDepth > MIN_BIT_DEPTH) panelSettings.bitDepth--;
    else panelSettings.panelCount--;
    panelFellBack = true;
    Serial.printf("[WARN] HUB75: trying %d panel(s), %d bit, %s buffer\n", panelSettings.panelCount,
                  panelSettings.bitDepth, panelSettings.doubleBuffer ? "double" : "single");
    if (startMatrix()) return true;
  }
  return false;   // matrix stays nullptr: nothing draws, but WiFi and the page still work
}

// Panel brightness = master: hardware dimming in the patched Protomatter
// (shorter LED on time per bitplane, every color step and the refresh rate
// stay, 255 = the undimmed code path). No dither involved; the content
// brightness is the one the dither makes (dither.ino). Cheap: only calls the
// library when the value changed. 0 keeps a sliver of light in the library,
// so combinedBrightness() also gives 0 then (dark panel).
// While the boot screen is up it has its own brightness instead: always
// bootTune.brightness (60 %), brighter during the outro; when the boot screen
// ends, the board's panel brightness comes back.

/* ---- boot screen values (boot_defaults.h) ---------------------------------
   The timing and look of the star and the outro, and the boot colors. They
   start at the defaults of boot_defaults.h; tools/boot_admin.py changes them
   live (POST /boot/tune) to try them out. Not saved on the board: a reboot
   brings the defaults back, the tool writes good values into boot_defaults.h. */
struct BootTune {
#define BOOT_TUNE_MEMBER(key, def, lo, hi) float key = def;
  BOOT_TUNE_FIELDS(BOOT_TUNE_MEMBER)
#undef BOOT_TUNE_MEMBER
};
static BootTune bootTune;

struct BootTuneField { const char* key; float BootTune::* value; float lo, hi; };
static const BootTuneField BOOT_TUNE_TABLE[] = {
#define BOOT_TUNE_ROW(key, def, lo, hi) { #key, &BootTune::key, lo, hi },
  BOOT_TUNE_FIELDS(BOOT_TUNE_ROW)
#undef BOOT_TUNE_ROW
};

struct BootPaletteColor { char name[24]; uint8_t r, g, b; };
static BootPaletteColor bootPalette[BOOT_PALETTE_MAX] = {
#define BOOT_PALETTE_ROW(name, r, g, b) { name, r, g, b },
  BOOT_PALETTE_DEFAULTS(BOOT_PALETTE_ROW)
#undef BOOT_PALETTE_ROW
};
static int bootPaletteCount = 0
#define BOOT_PALETTE_COUNT(name, r, g, b) + 1
  BOOT_PALETTE_DEFAULTS(BOOT_PALETTE_COUNT)
#undef BOOT_PALETTE_COUNT
  ;
static int bootMixedPercent = BOOT_MIXED_PERCENT;
static bool bootTuneTouched = false;   // POST /boot/tune since the start (else: the built-in values)

static int bootBrightnessBase255() { return (int)lroundf(bootTune.brightness * 255 / 100); }

static bool bootScreenOn = false;   // the boot screen is on the panels (the star may move)
static int bootBrightness255 = 100 * 255 / 100;   // 0 - 255, raised by the outro
static bool waitingShown = false;   // "waiting for pixels" is on the panels (after the outro)
static int waitingBrightness255 = 0;   // its pulse, by the hardware dimming

// Hard ceiling of the hardware dimming (power, heat): 100 % on the page's main
// brightness slider (and on the boot screen) is only this much of what the panels
// could do. Nothing can go above it.
// tools/flash.py --full-brightness builds with -DPANEL_MASTER_CEILING_PERCENT=100.
#ifndef PANEL_MASTER_CEILING_PERCENT
#define PANEL_MASTER_CEILING_PERCENT 50
#endif

void updateMasterBrightness() {
  static int applied = -1;
  if (!matrix) return;
  int want = bootScreenOn ? bootBrightness255
           : waitingShown ? waitingBrightness255
                          : (min((int)panelSettings.panelBrightness, 100) * 255 + 50) / 100;
  want = want * PANEL_MASTER_CEILING_PERCENT / 100;   // hard ceiling: the 100 % of every slider is this much of the hardware
  if (want == applied) return;
  applied = want;
  matrix->setBrightness((uint8_t)applied);
}

/* ---- small drawing helpers ---- */

static void cancelBootOutro();

bool bootScreenIsShown() { return bootScreenOn; }

// The boot screen is over (blanked, or the drawing took the panels): no more
// star frames, the panel brightness of the board again.
void endBootScreen() {
  if (waitingShown) { waitingShown = false; if (!bootScreenOn) updateMasterBrightness(); }
  if (!bootScreenOn) return;
  bootScreenOn = false;
  cancelBootOutro();
  updateMasterBrightness();
}

// Black on both buffers: with double buffering one show() only swaps in one
// of them, the other would still hold the old picture and come back later.
void blankDisplay() {
  if (matrix) {
    for (int i = 0; i < 2; i++) {
      matrix->fillScreen(0);
      matrix->show();
    }
  }
  endBootScreen();   // after the black: the brightness change is never seen
}

// A dark panel with one lit pixel (the "still alive" pixel of the schedule).
void showSinglePixel(int x, int y, uint16_t color) {
  if (!matrix) return;
  matrix->fillScreen(0);
  matrix->drawPixel(x, y, color);
  matrix->show();
}

// The picture in memory (RGB565, row by row) and its real height. Used by the
// drawing, which copies its whole picture at once. The height is the one the
// panels were started with, which differs from the settings until a reboot.
uint16_t* displayPixels() {
  return matrix ? matrix->getBuffer() : nullptr;
}

int displayPixelHeight() {
  return matrix ? matrix->height() : 0;
}

void showDisplay() {
  if (matrix) matrix->show();
}

/* ---- the star under the name -------------------------------------------
   Two panels (64x64): the lower panel is empty while the boot screen is up,
   so a small lo-fi star twinkles in its middle. White only, 4 gray levels,
   60 frames a second (then tinted with the board's
   boot color, see tintBootScreen). The coordinates are the logical ones, so the
   cable layout (serpentine or progressive) does not matter. */
static unsigned long bootStarFrameMs() { return (unsigned long)bootTune.starFrameMs; }

// The boot screen, its intro and the outro draw at a fixed 60 frames a second
// (smooth spin and moves); the twinkle time only sets how often the random
// parts (flash, flickering tips, glitter) change. Steps of 1/60 s on the
// microsecond clock, so the rate does not drift; behind = the next one now.
const uint32_t BOOT_FRAME_US = 1000000 / 60;
static bool bootFrameDue(uint32_t& nextAt) {
  uint32_t now = micros();
  if ((int32_t)(now - nextAt) < 0) return false;
  nextAt += BOOT_FRAME_US;
  if ((int32_t)(now - nextAt) >= 0) nextAt = now + BOOT_FRAME_US;
  return true;
}
const int STAR_SPARKLES_MAX = 16;
static const uint8_t STAR_LEVELS[4] = { 0, 40, 120, 255 };   // lo-fi: off, dim, mid, full

struct StarSparkle { int8_t dx, dy; uint8_t life; };
static StarSparkle starSparkles[STAR_SPARKLES_MAX];

// A new star on every boot: size, ray count (4, 6 or 8), spin and glitter
// amount are picked at random the first time the star is drawn.
struct StarLook { bool picked; int rays, size, sparkles; float spin; };
static StarLook starLook = { false, 4, 7, 8, 0 };

static void updateStarLook() {
  if (starLook.picked) return;
  starLook.picked = true;
  uint32_t h = esp_random();
  starLook.rays     = 4 + 2 * (h % 3);      h /= 3;         // 4, 6 or 8 rays
  starLook.size     = 4 + h % 9;            h /= 9;         // longest ray 4 - 12 px (+2 in a flash)
  starLook.sparkles = h % (STAR_SPARKLES_MAX + 1);  h /= STAR_SPARKLES_MAX + 1;   // 0 - 16 glitter pixels
  // spin in radians a second: a third stand still, the others turn slowly
  // or faster, either way round
  static const float SPINS[5] = { 0.08f, 0.15f, 0.25f, 0.4f, 0.65f };
  int spin = h % 15;                        h /= 15;
  starLook.spin = spin < 5 ? 0 : SPINS[spin % 5] * ((h & 1) ? -1 : 1);
  for (int i = 0; i < STAR_SPARKLES_MAX; i++) starSparkles[i].life = 0;
}

// The star as drawn: the random look, or the fixed values of bootTune where set.
static int starRays()     { return bootTune.starRays >= 1 ? (int)bootTune.starRays : starLook.rays; }
static int starSize()     { return bootTune.starSize >= 1 ? (int)bootTune.starSize : starLook.size; }
static int starSparkleCount() {
  return bootTune.starSparkles >= 0 ? min((int)bootTune.starSparkles, STAR_SPARKLES_MAX) : starLook.sparkles;
}
static float starSpin()   { return bootTune.starSpinRandom >= 0.5f ? starLook.spin : bootTune.starSpin; }

// The outro when the web page is first opened (see updateBootOutro): the star
// glides to the middle of both panels and grows, the text is pushed out at
// the top, then the star fades out. Normal boot screen: no shift, full size.
static int bootTextShiftY = 0;      // the name and status lines move up by this
static float starCenterY = -1;      // < 0: the middle of the lower panel
static float starScale = 1;         // 1.3 at the end of the move
static float starSpinExtra = 0;    // radians added to the spin (the outro winds it up before the fade)
static float starOutroMove = 0;     // 0 - 1: how far the outro moved the star (its offset goes away)
static float starFade = 1;          // 1 = full, 0 = gone (the 8x8 Bayer pattern of dither.ino: pixels drop out)

// eased in and out, also smooth in its acceleration (smootherstep)
static float smoothStep(float t) {
  t = constrain(t, 0.0f, 1.0f);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/* ---- the intro: text and star slide in when the boot screen appears -------
   bootTune.textIntro / starIntro: 0 = no slide, 1 from the left, 2 from the
   right, 3 from the top, 4 from the bottom; each after its own delay and in
   its own time, eased in and out. Before its delay a part is outside the
   panels (not seen). */
static unsigned long bootScreenStartMs = 0;   // when the boot screen appeared

// 0 = still outside, 1 = in place
static float bootIntroDone(float direction, float delayMs, float durationMs) {
  if (direction < 0.5f) return 1;
  float t = (float)(millis() - bootScreenStartMs) - delayMs;
  if (t < 0) return 0;
  if (durationMs <= 0) return 1;
  return smoothStep(t / durationMs);
}

// true while a part is still on its way in (the boot screen then draws more often)
static bool bootIntroRunning() {
  return bootIntroDone(bootTune.textIntro, bootTune.textIntroDelayMs, bootTune.textIntroMs) < 1
      || bootIntroDone(bootTune.starIntro, bootTune.starIntroDelayMs, bootTune.starIntroMs) < 1;
}

// the shift of a part: `away` pixels out in its direction, none when in place
static void bootIntroShift(float direction, float done, int awayX, int awayYUp, int awayYDown, int& dx, int& dy) {
  float rest = 1 - done;
  dx = dy = 0;
  switch ((int)lroundf(direction)) {
    case 1: dx = -(int)lroundf(awayX * rest); break;
    case 2: dx =  (int)lroundf(awayX * rest); break;
    case 3: dy = -(int)lroundf(awayYUp * rest); break;
    case 4: dy =  (int)lroundf(awayYDown * rest); break;
  }
}


static bool bootStarFits() {
  return matrix && panelSettings.panelCount == 2 && matrix->height() == 2 * PIXELS_PER_PANEL;
}

static void plotStar(int x, int y, int level) {
  if (level <= 0) return;
  // fading: fewer and fewer pixels by the dither pattern, the rest stay as they are
  if (starFade < 1 && bayer8[(y & 7) * 8 + (x & 7)] >= (int)(starFade * 64)) return;
  uint8_t v = STAR_LEVELS[min(level, 3)];
  matrix->drawPixel(x, y, matrix->color565(v, v, v));
}

static void drawBootStar() {
  if (!bootStarFits()) return;
  updateStarLook();
  // one center pixel, every ray a line one pixel wide; the first ray starts
  // up right (the star is turned 45 degrees), the others evenly around it,
  // and the whole star turns at the board's spin
  // the middle of the lower panel + bootTune.starOffsetX / Y; the outro takes the
  // star from there to the middle of both panels
  int cx = matrix->width() / 2 + (int)lroundf(bootTune.starOffsetX * (1 - starOutroMove));
  int cy = starCenterY < 0 ? PIXELS_PER_PANEL + PIXELS_PER_PANEL / 2 + (int)lroundf(bootTune.starOffsetY)
                           : (int)lroundf(starCenterY);
  const int size = (int)lroundf(starSize() * starScale), rays = starRays();
  {
    // the intro: from outside the panels (its longest ray and a flash included)
    int margin = size + 4, dx, dy;
    float done = bootIntroDone(bootTune.starIntro, bootTune.starIntroDelayMs, bootTune.starIntroMs);
    bootIntroShift(bootTune.starIntro, done, cx + margin, cy + margin, matrix->height() - cy + margin, dx, dy);
    cx += dx;
    cy += dy;
  }
  float t = millis() / 1000.0f;
  float pulse = (sinf(t * bootTune.pulseSpeed) + 1) * 0.5f;   // the rays grow and shrink
  // the random parts (flash, tips, glitter) change at the twinkle rate; the
  // frames (spin, pulse, moves) come at 60 a second whatever it is
  static unsigned long twinkleAt = 0;
  static bool glint = false;
  static uint32_t tipBits = 0;
  bool twinkle = millis() - twinkleAt >= bootStarFrameMs();
  if (twinkle) {
    twinkleAt = millis();
    int glintEvery = (int)bootTune.glintEvery;
    glint = glintEvery > 0 && (esp_random() % glintEvery) == 0;   // now and then a flash
    tipBits = esp_random();
  }
  // the rays: the same length in every direction (measured along the ray, not
  // in x / y steps, so the tips lie on a circle, not on a square). Growing
  // (the outro) makes the rays longer: the bright core and the dim tip keep
  // the pixel length of the star as it was, the extra length goes in between.
  const int baseSize = starSize();
  float baseMin = max(2, baseSize / 3);
  float baseLen = baseMin + pulse * (baseSize - baseMin);
  float len = baseLen + (size - baseSize) + (glint ? 2 : 0);
  float core = baseLen / 3, tail = baseLen / 3;

  plotStar(cx, cy, 3);
  for (int r = 0; r < rays; r++) {
    float a = -PI / 4 + starSpin() * t + starSpinExtra + r * 2 * PI / rays;
    float dx = cosf(a), dy = sinf(a);
    float step = 1.0f / max(fabsf(dx), fabsf(dy));          // one pixel per step, no gaps
    int steps = max(1, (int)lroundf(len / step));            // the length along the ray
    int lastX = cx, lastY = cy;
    for (int i = 1; i <= steps; i++) {
      int x = cx + (int)lroundf(dx * i * step), y = cy + (int)lroundf(dy * i * step);
      if (x == lastX && y == lastY) continue;
      lastX = x; lastY = y;
      // bright near the center, dimmer to the tip, one step at a time
      float d = i * step;
      int level = d <= core + 0.5f ? 3 : (d < len - tail + 0.5f ? 2 : 1);
      if (i == steps && ((tipBits >> r) & 1)) level = 0;   // the tips flicker
      plotStar(x, y, level);
    }
  }
  // glitter: single pixels around the star that light up and fade out, in a
  // round field up to about twice the longest ray; on the lower panel only
  // (not into the text) until the outro moves the star to the middle
  int reach = min((int)lroundf(2 * len) + 6, 31);
  int reachY = min(reach, 15 + (int)lroundf(16 * starOutroMove));
  for (int i = 0; i < starSparkleCount(); i++) {
    StarSparkle& s = starSparkles[i];
    if (s.life == 0) {
      if (!twinkle || esp_random() % 6) continue;                        // not every free one starts at once
      float sa = (esp_random() % 3600) * (2 * PI / 3600);
      float sr = sqrtf((esp_random() % 1000) / 1000.0f) * reach;        // even over the round field
      s.dx = (int8_t)lroundf(cosf(sa) * sr);
      s.dy = (int8_t)constrain((int)lroundf(sinf(sa) * sr), -reachY, reachY);
      if (abs(s.dx) < 2 && abs(s.dy) < 2) continue;          // not on the center
      s.life = 3;
    }
    plotStar(cx + s.dx, cy + s.dy, s.life);
    if (twinkle) s.life--;
  }
}

// loop() and the boot waits: the boot screen again with the next star frame
// (both buffers hold the whole picture, so all of it is drawn each time).
static char bootFontShown[16] = "";
static char bootStatus1[24] = "", bootStatus2[24] = "";
static bool bootHasStatus1 = false, bootHasStatus2 = false;
static void drawBootScreen(const char* fontName, const char* status1, const char* status2);

void updateBootStar() {
  static uint32_t nextAt = 0;
  if (!bootScreenOn) return;
  bool intro = bootIntroRunning();   // sliding in: also on one panel
  if (!intro && !bootStarFits()) return;
  if (!bootFrameDue(nextAt)) return;
  char font[16];
  char line1[24], line2[24];
  strlcpy(font, bootFontShown, sizeof(font));
  strlcpy(line1, bootStatus1, sizeof(line1));
  strlcpy(line2, bootStatus2, sizeof(line2));
  drawBootScreen(font, bootHasStatus1 ? line1 : nullptr, bootHasStatus2 ? line2 : nullptr);
}

// While booting: the board's name in the top left corner, then up to two
// short status lines under it in a small font (an IP like 192.168.100.200
// fits in 60 px). The name is in Settings > Boot font (default: the built-in
// 5x7, 6 px per letter: matrix1234 = 53 px fits a 64 px panel). A name too
// wide for the panel goes on two lines, split at its last hyphen or before
// the digits at its end ("matrix" over "1234").
static uint16_t bootColor;
static void plotBootPixel(int x, int y) { matrix->drawPixel(x, y, bootColor); }

static int bootSplit(const char* name) {
  const char* dash = strrchr(name, '-');
  if (dash && dash != name && dash[1]) return dash - name;
  int end = strlen(name), digits = end;
  while (digits > 0 && isdigit((unsigned char)name[digits - 1])) digits--;
  if (digits > 0 && digits < end) return digits;
  return end / 2;
}

/* ---- the boot screen's color (Device settings bootColor) ------------------
   Drawn in gray first, then every lit pixel gets the board's color at its gray
   level: one of the colors of bootPalette (boot_defaults.h: white, blue,
   forestgreen, gold), or "mixed" (BOOT_MIXED_PERCENT of the boards): each
   pixel one of them, fixed by its place, so nothing flickers from frame to
   frame. tools/flash.py picks the color with the new board id; a board
   without one (flashed before there was a boot color, or its color is no
   longer in the list) picks its own on the first boot (pickBootColor) and
   saves it. It stays the same on every reset. */
static const char BOOT_COLOR_MIXED[] = "mixed";

// 0 ... count - 1 = bootPalette, count = mixed, -1 unknown
int bootColorIndex(const char* name) {
  if (!name) return -1;
  for (int i = 0; i < bootPaletteCount; i++) if (strcmp(name, bootPalette[i].name) == 0) return i;
  if (strcmp(name, BOOT_COLOR_MIXED) == 0) return bootPaletteCount;
  return -1;
}

// The same draw as tools/flash.py: mixed BOOT_MIXED_PERCENT, else one of the
// list. The chip's MAC is mixed in, so boards differ even if the random source
// is not seeded yet this early in the boot.
const char* pickBootColor() {
  uint64_t mac = ESP.getEfuseMac();
  uint32_t h = esp_random() ^ (uint32_t)mac ^ (uint32_t)(mac >> 32) * 2654435761u ^ micros();
  h ^= h >> 16; h *= 0x7feb352d; h ^= h >> 15;
  if ((int)(h % 100) < bootMixedPercent || bootPaletteCount == 0) return BOOT_COLOR_MIXED;
  return bootPalette[(h / 100) % bootPaletteCount].name;
}

// Every lit pixel in rows y0 ... y1 - 1 gets the color (index as bootColorIndex)
// at its gray level. White (255, 255, 255) leaves the gray as it is.
static void tintRows(int color, int y0, int y1) {
  if (color < 0 || color > bootPaletteCount || bootPaletteCount == 0) return;   // unknown: the gray stays
  if (color < bootPaletteCount && bootPalette[color].r == 255 && bootPalette[color].g == 255
      && bootPalette[color].b == 255) return;   // white: the gray as drawn
  uint16_t* pixels = matrix->getBuffer();
  if (!pixels) return;
  int w = matrix->width();
  y0 = max(y0, 0); y1 = min(y1, (int)matrix->height());
  for (int i = y0 * w; i < y1 * w; i++) {
    uint16_t p = pixels[i];
    if (!p) continue;
    int level = ((p >> 5) & 0x3F) * 255 / 63;   // gray: the green bits hold the level
    int c = color;
    if (c == bootPaletteCount) {                // mixed: a fixed hash of the place
      uint32_t h = (uint32_t)i * 2654435761u;
      c = (int)((h >> 24) % bootPaletteCount);
    }
    const BootPaletteColor& rgb = bootPalette[c];
    pixels[i] = matrix->color565(rgb.r * level / 255, rgb.g * level / 255, rgb.b * level / 255);
  }
}

// tools/boot_admin.py: a color tried on the boot screen during a test (not saved)
static char bootPreviewColor[24] = "";
static bool bootTestIsOn();

static void tintBootScreen() {
  const char* color = bootPreviewColor[0] && bootTestIsOn() ? bootPreviewColor : deviceSettings.bootColor;
  tintRows(bootColorIndex(color), 0, matrix->height());
}

static void drawBootScreen(const char* fontName, const char* status1, const char* status2) {
  if (!matrix) return;
  // remembered for the star's frames (updateBootStar)
  strlcpy(bootFontShown, fontName, sizeof(bootFontShown));
  bootHasStatus1 = status1 != nullptr;
  bootHasStatus2 = status2 != nullptr;
  strlcpy(bootStatus1, status1 ? status1 : "", sizeof(bootStatus1));
  strlcpy(bootStatus2, status2 ? status2 : "", sizeof(bootStatus2));
  if (!bootScreenOn) {   // the boot screen starts: at its own brightness, the intro begins
    bootScreenOn = true;
    waitingShown = false;   // a waiting screen starts from the beginning after it
    bootScreenStartMs = millis();
    bootBrightness255 = bootBrightnessBase255();
    updateMasterBrightness();
  }
  const char* name = deviceSettings.hostname;
  int font = pixelFontIndex(fontName);   // 0 / -1: the built-in 5x7
  int panelWidth = matrix->width();
  bootColor = matrix->color565(120, 120, 120);
  matrix->fillScreen(0);
  matrix->setTextWrap(false);                // too long: cut at the edge, never over the next line
  matrix->setTextColor(bootColor);
  int nameLength = strlen(name);
  int lineHeight = font > 0 ? pixelFontLineHeight(font) : 8;
  int nameWidth = font > 0 ? pixelFontTextWidth(font, name) : nameLength * 6 - 1;
  int split = nameWidth > panelWidth ? bootSplit(name) : nameLength;
  const char* second = name + split + (name[split] == '-' ? 1 : 0);
  // the intro: the text block comes in from outside the panels
  int x, introY;
  bootIntroShift(bootTune.textIntro, bootIntroDone(bootTune.textIntro, bootTune.textIntroDelayMs, bootTune.textIntroMs),
                 panelWidth, PIXELS_PER_PANEL, matrix->height(), x, introY);
  int y = -bootTextShiftY + introY;
  if (font > 0) {
    pixelFontDraw(font, name, split, x, y, plotBootPixel);
    if (*second) { y += lineHeight; pixelFontDraw(font, second, -1, x, y, plotBootPixel); }
  } else {
    matrix->setFont(nullptr);                // built-in font: the cursor is the top left corner
    matrix->setCursor(x, y);
    for (int i = 0; i < split; i++) matrix->print(name[i]);
    if (*second) { y += lineHeight; matrix->setCursor(x, y); matrix->print(second); }
  }
  matrix->setFont(&TomThumb);                // from here the cursor is the baseline; 5 px letters, 7 px apart
  y += lineHeight + 7;
  if (status1) { matrix->setCursor(x, y); matrix->print(status1); y += 7; }
  if (status2) { matrix->setCursor(x, y); matrix->print(status2); }
  matrix->setFont(nullptr);
  drawBootStar();
  tintBootScreen();
  matrix->show();
}

/* ---- the outro: the first time the web page is opened ---------------------
   While the boot screen is still up (it stays until Play), the
   first page load after a boot ends it: in bootTune.moveMs the star moves
   (eased in and out) from the middle of the lower panel to the middle of both
   panels and grows by starGrow %, while the name and the status lines are
   pushed out at the top and the brightness rises from brightness to
   outroBrightness %; the star twinkles on for holdMs, then fades out in
   fadeMs: by the panel's hardware dimming (the LED on time, 256 even steps)
   on a perceptual curve (fadeGamma), down to dimFloor / 256; only below that,
   where the hardware steps get coarse, its pixels drop out by ordered
   dithering. The panels stay black until Play (or a reboot), back at the
   board's brightness. One panel: no star, the text is pushed out, then black.

   The spin on top of the star's own (in its direction): during the move it
   follows the easing curve (slow start, moveSpin rad/s halfway, back to the
   star's own speed in the middle), stays at that for spinPauseMs, then eases
   in (grows with the square of the time) to spinAtFade at the fade and keeps
   growing evenly to spinEnd while the star fades out. */
static bool bootPreviewOn = false;              // Settings > Boot font preview (below)
static volatile bool bootOutroAsked = false;     // set by the web server task
static bool bootOutroUsed = false;               // only the first page load after a boot
static bool bootOutroOn = false;
static unsigned long bootOutroStartMs = 0;

// tools/boot_admin.py: the boot screen held on the panels to try values out
enum BootTestMode { BOOT_TEST_OFF, BOOT_TEST_SCREEN, BOOT_TEST_OUTRO, BOOT_TEST_LOOP, BOOT_TEST_COLORS, BOOT_TEST_WAITING };
static BootTestMode bootTest = BOOT_TEST_OFF;
static bool bootWaitingReached = false;   // the outro ran: "waiting for pixels" whenever nothing plays

/* ---- "waiting for pixels": after the outro, until Play ---------------------
   The outro ends in black; after bootTune.waitingDelayMs the words "waiting
   for pixels" fade in (waitingFadeInMs) on the top panel in the built-in 5x7
   font, centered, in the board's boot color, and pulse between waitingMax and
   waitingMin % brightness (one round in waitingPulseMs, 0 = steady). The pulse
   is the panel's hardware dimming on the outro's curve (fadeGamma); below
   dimFloor the pixels drop out by the 8x8 dither pattern. It comes back after
   nothing shown, a font preview or the schedule's off time; the drawing ends it. */
static const char WAITING_TEXT[] = BOARD_WAITING_TEXT;   // en: "waiting for pixels", de: "Warte auf Pixel"
static unsigned long waitingStartMs = 0;
static uint32_t waitingNextAt = 0;

static void drawWaitingScreen(unsigned long t) {
  const float gamma = max(bootTune.fadeGamma, 0.1f);
  const float pMax = powf(bootTune.waitingMax / 100.0f, 1 / gamma);
  const float pMin = powf(min(bootTune.waitingMin, bootTune.waitingMax) / 100.0f, 1 / gamma);
  // p: the light to the eye, 0 - 1
  float p = 0, s = (float)t - bootTune.waitingDelayMs;
  if (s >= 0) {
    if (s < bootTune.waitingFadeInMs) p = pMax * smoothStep(s / bootTune.waitingFadeInMs);
    else if (bootTune.waitingPulseMs < 1) p = pMax;
    else p = pMin + (pMax - pMin) * 0.5f * (1 + cosf(2 * PI * (s - bootTune.waitingFadeInMs) / bootTune.waitingPulseMs));
  }
  // in hardware steps of 1/256 (setBrightness b = (b + 1) / 256), as in the outro's fade
  float light = powf(p, gamma) * 256;
  const float floorStep = bootTune.dimFloor;
  float keep = 1;
  if (light >= floorStep) waitingBrightness255 = constrain((int)lroundf(light) - 1, 0, 255);
  else { waitingBrightness255 = (int)floorStep - 1; keep = light / floorStep; }
  updateMasterBrightness();

  matrix->fillScreen(0);
  if (keep > 0) {
    // the words on as few lines as fit the width (6 px a letter)
    const int w = matrix->width(), maxChars = (w + 1) / 6;
    char lines[4][24];
    int count = 0;
    char words[sizeof(WAITING_TEXT)];
    strlcpy(words, WAITING_TEXT, sizeof(words));
    for (char* word = strtok(words, " "); word; word = strtok(nullptr, " ")) {
      if (count && (int)(strlen(lines[count - 1]) + 1 + strlen(word)) <= maxChars) {
        strlcat(lines[count - 1], " ", sizeof(lines[0]));
        strlcat(lines[count - 1], word, sizeof(lines[0]));
      } else if (count < 4) {
        strlcpy(lines[count++], word, sizeof(lines[0]));
      }
    }
    const int panelH = min((int)PIXELS_PER_PANEL, (int)matrix->height());
    int y = (panelH - (count * 8 - 1)) / 2;
    matrix->setFont(nullptr);   // the built-in 5x7: the cursor is the top left corner
    matrix->setTextWrap(false);
    matrix->setTextColor(matrix->color565(255, 255, 255));
    for (int i = 0; i < count; i++, y += 8) {
      matrix->setCursor((w - ((int)strlen(lines[i]) * 6 - 1)) / 2, y);
      matrix->print(lines[i]);
    }
    uint16_t* pixels = matrix->getBuffer();
    if (keep < 1 && pixels) {   // the dimmest part: pixels drop out
      for (int yy = 0; yy < panelH; yy++)
        for (int x = 0; x < w; x++)
          if (bayer8[(yy & 7) * 8 + (x & 7)] >= (int)(keep * 64)) pixels[yy * w + x] = 0;
    }
    tintBootScreen();
  }
  matrix->show();
}

// one frame when due; from its start when it was not on the panels
static void stepWaitingScreen() {
  if (!matrix) return;
  if (!waitingShown) {
    waitingShown = true;
    waitingStartMs = millis();
    waitingNextAt = micros();
  }
  if (!bootFrameDue(waitingNextAt)) return;
  drawWaitingScreen(millis() - waitingStartMs);
}

static unsigned long waitingTestMs() {   // outro / loop test: the waiting screen this long
  return (unsigned long)(bootTune.waitingDelayMs + bootTune.waitingFadeInMs + 2 * max(bootTune.waitingPulseMs, 1000.0f));
}

// loop(), when no drawing is shown and the outro is over: true while it is shown
bool updateWaitingScreen() {
  if (!bootWaitingReached || bootTune.waitingOn < 0.5f) {
    if (waitingShown) blankDisplay();   // switched off in the boot admin
    return false;
  }
  stepWaitingScreen();
  return true;
}

static void cancelBootOutro() {
  bootOutroOn = false;
  bootTextShiftY = 0;
  starOutroMove = 0;
  starCenterY = -1;
  starScale = 1;
  starSpinExtra = 0;
  starFade = 1;
  bootBrightness255 = bootBrightnessBase255();
  updateMasterBrightness();
}

// web server: the page "/" was sent
void askBootOutro() {
  bootOutroAsked = true;
}

static void startBootOutro() {
  bootOutroOn = true;
  bootOutroStartMs = millis();
}

static void redrawBootScreen() {
  char font[16], line1[24], line2[24];
  strlcpy(font, bootFontShown, sizeof(font));
  strlcpy(line1, bootStatus1, sizeof(line1));
  strlcpy(line2, bootStatus2, sizeof(line2));
  drawBootScreen(font, bootHasStatus1 ? line1 : nullptr, bootHasStatus2 ? line2 : nullptr);
}

// One outro frame when it is due. False when the outro is over (or was
// never on): then the panels are black and the boot screen has ended.
static bool stepBootOutro() {
  if (!bootOutroOn) return false;
  if (!bootScreenOn) { cancelBootOutro(); return false; }   // something else took the panels
  static uint32_t nextAt = 0;
  if (!bootFrameDue(nextAt)) return true;
  const float moveMs = max(bootTune.moveMs, 1.0f), fadeMs = max(bootTune.fadeMs, 1.0f);
  unsigned long t = millis() - bootOutroStartMs;
  const unsigned long fadeAt = (unsigned long)(bootTune.moveMs + bootTune.holdMs);
  if (t >= fadeAt + (unsigned long)bootTune.fadeMs) {
    blankDisplay();   // black on both buffers, ends the boot screen and the outro, brightness back
    if (bootTest == BOOT_TEST_OFF) bootWaitingReached = true;   // "waiting for pixels" from now on
    return false;
  }
  float move = smoothStep((float)t / moveMs);
  float fade = t > fadeAt ? (float)(t - fadeAt) / fadeMs : 0;
  bootBrightness255 = bootBrightnessBase255()
                    + (int)lroundf((bootTune.outroBrightness - bootTune.brightness) * 255 / 100.0f * move);
  // the extra spin angle = the integral of the extra speed (see above)
  {
    const float moveS = moveMs / 1000.0f;
    // smootherstep's slope peaks at 15/8: the angle that gives moveSpin there
    float angle = bootTune.moveSpin * moveS / 1.875f * move;
    const float rampAt = (bootTune.moveMs + bootTune.spinPauseMs) / 1000.0f;
    const float ramp = max(fadeAt / 1000.0f - rampAt, 0.001f);   // ease-in time up to the fade
    const float fadeS = fadeMs / 1000.0f;
    float s = t / 1000.0f - rampAt;
    if (s > 0) {
      float r = min(s, ramp);
      angle += bootTune.spinAtFade * r * r * r / (3 * ramp * ramp);
      if (s > ramp) {
        float f = s - ramp;                              // seconds into the fade
        angle += bootTune.spinAtFade * f + (bootTune.spinEnd - bootTune.spinAtFade) * f * f / (2 * fadeS);
      }
    }
    starSpinExtra = (starSpin() < 0 ? -1 : 1) * angle;
  }
  starFade = 1;
  if (fade > 0) {
    // the light wanted, in hardware steps of 1/256 (setBrightness b = (b + 1) / 256)
    const float floorStep = bootTune.dimFloor;
    float light = powf(1 - fade, bootTune.fadeGamma) * (bootBrightness255 + 1);
    if (light >= floorStep) {
      bootBrightness255 = constrain((int)lroundf(light) - 1, 0, 255);   // physical dimming only
    } else {
      bootBrightness255 = (int)floorStep - 1;                           // dimmest step kept,
      starFade = light / floorStep;                                     // pixels drop out for the rest
    }
  }
  updateMasterBrightness();
  const int h = matrix->height();
  const float fromY = PIXELS_PER_PANEL + PIXELS_PER_PANEL / 2 + bootTune.starOffsetY, toY = h / 2.0f;
  starCenterY = fromY + (toY - fromY) * move;
  starOutroMove = move;
  starScale = 1 + bootTune.starGrow / 100.0f * move;
  // the text block is at most about half a panel high: pushed up by a whole
  // panel it is gone (the star pushes it from below on two panels)
  bootTextShiftY = (int)lroundf(PIXELS_PER_PANEL * move);
  redrawBootScreen();
  return true;
}

// loop(): true while the outro is on the panels (it draws its frames itself)
bool updateBootOutro() {
  if (bootOutroAsked) {
    bootOutroAsked = false;
    if (!bootOutroUsed) {
      bootOutroUsed = true;
      if (bootScreenOn && !bootPreviewOn && bootTest == BOOT_TEST_OFF && matrix) startBootOutro();
    }
  }
  return stepBootOutro();
}

void showBootMessage(const char* status1, const char* status2) {
  drawBootScreen(deviceSettings.bootFont, status1, status2);
}

// Settings > Boot font: a choice on the page shows the boot screen with that
// font for a few seconds (not saved), then the drawing comes back.
const unsigned long BOOT_PREVIEW_MS = 3000;
static unsigned long bootPreviewEndsAtMs = 0;

void showBootPreview(const char* fontName, const char* status1, const char* status2) {
  if (!matrix || panelIsScheduledOff()) return;   // off by the schedule: stays dark
  bootTest = BOOT_TEST_OFF;
  cancelBootOutro();                              // the preview shows the plain boot screen
  drawBootScreen(fontName, status1, status2);
  bootPreviewOn = true;
  bootPreviewEndsAtMs = millis() + BOOT_PREVIEW_MS;
}

/* ---- test modes for tools/boot_admin.py ------------------------------------
   screen: the boot screen (with its intro) stays until stopped.
   outro:  the boot screen, then the outro once its intro is over and
           waitMs passed (at once when the screen is already up), then black.
   loop:   screen, outro, a moment of black, again and again.
   colors: every boot color (and mixed) as a line in the boot font, one under
           the other, at the boot brightness; `page` when they do not fit.
   waiting: the "waiting for pixels" screen until stopped (outro and loop
           also show it after the outro when waitingOn, for two pulses).
   Stop (off) gives the panels back like the end of the font preview. */
static unsigned long bootTestWaitMs = 1500;     // boot screen shown before the outro
const unsigned long BOOT_TEST_BLACK_MS = 1000;  // loop: black between two rounds
static int bootTestPhase = 0;                   // 0 screen, 1 outro, 2 black, 3 waiting
static unsigned long bootTestPhaseAt = 0;
static char bootTestFont[16] = "default";
static char bootTestLine1[24] = "", bootTestLine2[24] = "";
static int bootTestColorsPage = 0;
static int bootTestColorsPages = 1;             // as many pages as the font needs
static int bootTestColorsText = 0;              // 0 = the color's name, 1 = the board's name

static unsigned long bootIntroEndMs() {
  float end = 0;
  if (bootTune.textIntro >= 0.5f) end = max(end, bootTune.textIntroDelayMs + bootTune.textIntroMs);
  if (bootTune.starIntro >= 0.5f) end = max(end, bootTune.starIntroDelayMs + bootTune.starIntroMs);
  return (unsigned long)end;
}

// the boot screen from its start (the intro plays again)
static void startTestScreen() {
  cancelBootOutro();
  bootScreenOn = false;
  drawBootScreen(bootTestFont, bootTestLine1, bootTestLine2[0] ? bootTestLine2 : nullptr);
  bootTestPhase = 0;
  bootTestPhaseAt = millis();
}

static void drawBootColorsTest() {
  if (!matrix) return;
  if (!bootScreenOn) bootScreenStartMs = millis();
  bootScreenOn = true;                   // its own brightness, nothing else draws (updateBootPreview)
  cancelBootOutro();
  int font = pixelFontIndex(bootTestFont);
  int lineHeight = font > 0 ? pixelFontLineHeight(font) : 8;
  int perPage = max(1, (int)matrix->height() / lineHeight);
  int total = bootPaletteCount + 1;      // + mixed
  int pages = (total + perPage - 1) / perPage;
  bootTestColorsPages = pages;
  bootTestColorsPage = constrain(bootTestColorsPage, 0, pages - 1);
  bootColor = matrix->color565(120, 120, 120);   // the gray of the boot screen, then tinted like it
  matrix->fillScreen(0);
  matrix->setTextWrap(false);
  matrix->setTextColor(bootColor);
  matrix->setFont(nullptr);
  for (int line = 0; line < perPage; line++) {
    int c = bootTestColorsPage * perPage + line;
    if (c >= total) break;
    const char* text = bootTestColorsText ? deviceSettings.hostname
                     : (c < bootPaletteCount ? bootPalette[c].name : BOOT_COLOR_MIXED);
    int y = line * lineHeight;
    if (font > 0) pixelFontDraw(font, text, -1, 0, y, plotBootPixel);
    else { matrix->setCursor(0, y); matrix->print(text); }
    tintRows(c, y, y + lineHeight);
  }
  matrix->show();
}

// web server (POST /boot/show). mode: off, screen, outro, loop, colors.
// False for an unknown mode.
bool startBootTest(const char* mode, const char* fontName, const char* line1, const char* line2,
                   bool newStar, long waitMs, int page, int colorsText) {
  if (!matrix) return false;
  BootTestMode next;
  if (!strcmp(mode, "off")) next = BOOT_TEST_OFF;
  else if (!strcmp(mode, "screen")) next = BOOT_TEST_SCREEN;
  else if (!strcmp(mode, "outro")) next = BOOT_TEST_OUTRO;
  else if (!strcmp(mode, "loop")) next = BOOT_TEST_LOOP;
  else if (!strcmp(mode, "colors")) next = BOOT_TEST_COLORS;
  else if (!strcmp(mode, "waiting")) next = BOOT_TEST_WAITING;
  else return false;
  if (newStar) starLook.picked = false;
  bool fontChanged = fontName && pixelFontIndex(fontName) >= 0 && strcmp(fontName, bootTestFont) != 0;
  if (fontChanged) strlcpy(bootTestFont, fontName, sizeof(bootTestFont));
  if (line1) strlcpy(bootTestLine1, line1, sizeof(bootTestLine1));
  if (line2) strlcpy(bootTestLine2, line2, sizeof(bootTestLine2));
  if (waitMs >= 0) bootTestWaitMs = (unsigned long)min(waitMs, 60000L);
  if (page >= 0) bootTestColorsPage = page;
  if (colorsText >= 0) bootTestColorsText = colorsText ? 1 : 0;
  bootPreviewOn = false;   // the timed font preview ends

  BootTestMode was = bootTest;
  // the same outro / loop again (wait or text changed): it runs on, only
  // the values change; a new font or star starts the round again
  if (next == was && (next == BOOT_TEST_OUTRO || next == BOOT_TEST_LOOP) && !newStar && !fontChanged) return true;
  bootTest = next;
  if (next == BOOT_TEST_OFF) {
    if (was != BOOT_TEST_OFF) { blankDisplay(); redrawPixelImage(); }
    return true;
  }
  if (next == BOOT_TEST_COLORS) { drawBootColorsTest(); return true; }
  if (next == BOOT_TEST_WAITING) {
    if (was != BOOT_TEST_WAITING) blankDisplay();   // ends the boot screen; the waiting screen starts over
    return true;
  }
  // outro on a boot screen that is already up and in place: at once
  bool screenReady = (was == BOOT_TEST_SCREEN || (was == BOOT_TEST_LOOP && bootTestPhase == 0))
                     && bootScreenOn && !bootIntroRunning() && !newStar;
  if (next == BOOT_TEST_SCREEN || !screenReady) startTestScreen();
  if (next != BOOT_TEST_SCREEN && screenReady) {
    bootTestPhase = 1;
    startBootOutro();
  }
  return true;
}

// The values changed (POST /boot/tune): show them at once.
void bootTuneChanged() {
  if (bootTest == BOOT_TEST_COLORS) { drawBootColorsTest(); return; }
  if (bootScreenOn && !bootOutroOn) {
    bootBrightness255 = bootBrightnessBase255();
    updateMasterBrightness();
  }
}

static bool bootTestIsOn() { return bootTest != BOOT_TEST_OFF; }

const char* bootTestModeName() {
  static const char* const NAMES[] = { "off", "screen", "outro", "loop", "colors", "waiting" };
  return NAMES[bootTest];
}

static bool updateBootTest() {
  switch (bootTest) {
    case BOOT_TEST_OFF: return false;
    case BOOT_TEST_COLORS: return true;   // a still picture
    case BOOT_TEST_SCREEN: updateBootStar(); return true;
    case BOOT_TEST_WAITING: stepWaitingScreen(); return true;
    default: break;
  }
  // outro / loop
  if (bootTestPhase == 0) {
    updateBootStar();
    if (millis() - bootTestPhaseAt >= bootIntroEndMs() + bootTestWaitMs) { bootTestPhase = 1; startBootOutro(); }
  } else if (bootTestPhase == 1) {
    if (!stepBootOutro()) { bootTestPhase = bootTune.waitingOn >= 0.5f ? 3 : 2; bootTestPhaseAt = millis(); }
  } else if (bootTestPhase == 3) {
    stepWaitingScreen();
    if (millis() - bootTestPhaseAt >= waitingTestMs()) { blankDisplay(); bootTestPhase = 2; bootTestPhaseAt = millis(); }
  } else if (millis() - bootTestPhaseAt >= BOOT_TEST_BLACK_MS) {
    if (bootTest == BOOT_TEST_LOOP) startTestScreen();
    else { bootTest = BOOT_TEST_OFF; redrawPixelImage(); return false; }   // once: the panels go back
  }
  return true;
}

// loop(): true while the preview or a test is on the panel (nothing else is drawn)
bool updateBootPreview() {
  if (updateBootTest()) return true;
  if (!bootPreviewOn) return false;
  if ((long)(millis() - bootPreviewEndsAtMs) < 0) { updateBootStar(); return true; }
  bootPreviewOn = false;
  blankDisplay();
  redrawPixelImage();   // a still picture would otherwise stay dark
  return false;
}

/* ---- the values as JSON (GET / POST /boot/tune) ---- */

void bootTuneToJson(JsonObject out) {
  JsonObject tune = out["tune"].to<JsonObject>();
  for (const BootTuneField& f : BOOT_TUNE_TABLE) tune[f.key] = bootTune.*(f.value);
  JsonArray palette = out["palette"].to<JsonArray>();
  for (int i = 0; i < bootPaletteCount; i++) {
    char hex[8];
    snprintf(hex, sizeof(hex), "#%02x%02x%02x", bootPalette[i].r, bootPalette[i].g, bootPalette[i].b);
    JsonObject c = palette.add<JsonObject>();
    c["name"] = bootPalette[i].name;
    c["color"] = hex;
  }
  out["mixedPercent"] = bootMixedPercent;
  out["paletteMax"] = BOOT_PALETTE_MAX;
  out["tuned"] = bootTuneTouched;
  // the colors this firmware was built with: only these survive a restart as a board's color
  JsonArray builtin = out["builtinColors"].to<JsonArray>();
#define BOOT_PALETTE_NAME(name, r, g, b) builtin.add(name);
  BOOT_PALETTE_DEFAULTS(BOOT_PALETTE_NAME)
#undef BOOT_PALETTE_NAME
  JsonObject star = out["star"].to<JsonObject>();   // the star as it is drawn now
  updateStarLook();
  star["rays"] = starRays();
  star["size"] = starSize();
  star["sparkles"] = starSparkleCount();
  star["spin"] = starSpin();
  out["test"] = bootTestModeName();
  out["colorsPage"] = bootTestColorsPage;
  out["colorsPages"] = bootTestColorsPages;
  out["bootColor"] = deviceSettings.bootColor;
  out["previewColor"] = bootPreviewColor;
  out["bootFont"] = deviceSettings.bootFont;
  out["hostname"] = deviceSettings.hostname;
}

static bool validBootColorName(const char* name) {
  size_t n = strlen(name);
  if (n < 1 || n > 23 || !strcmp(name, BOOT_COLOR_MIXED)) return false;
  for (size_t i = 0; i < n; i++) {
    unsigned char ch = name[i];
    if (!islower(ch) && !isdigit(ch) && ch != '-') return false;
  }
  return true;
}

// Only the keys sent change (numbers are clamped to their range). The
// palette is replaced as a whole. False + error for a palette that does
// not fit; nothing changes then.
bool bootTuneFromJson(JsonObjectConst in, String& error) {
  JsonArrayConst palette = in["palette"].as<JsonArrayConst>();
  if (!palette.isNull()) {
    if (palette.size() < 1 || palette.size() > BOOT_PALETTE_MAX) {
      error = "palette: 1 to " + String(BOOT_PALETTE_MAX) + " colors";
      return false;
    }
    BootPaletteColor next[BOOT_PALETTE_MAX];
    int count = 0;
    for (JsonObjectConst c : palette) {
      const char* name = c["name"] | "";
      const char* hex = c["color"] | "";
      if (!validBootColorName(name)) { error = String("palette: bad name '") + name + "' (a-z, 0-9, -, up to 23, not mixed)"; return false; }
      for (int j = 0; j < count; j++) if (!strcmp(next[j].name, name)) { error = String("palette: '") + name + "' twice"; return false; }
      if (strlen(hex) != 7 || hex[0] != '#') { error = String("palette: color of '") + name + "' is not #rrggbb"; return false; }
      uint32_t rgb = strtoul(hex + 1, nullptr, 16);
      strlcpy(next[count].name, name, sizeof(next[count].name));
      next[count].r = rgb >> 16; next[count].g = (rgb >> 8) & 255; next[count].b = rgb & 255;
      count++;
    }
    memcpy(bootPalette, next, sizeof(next));
    bootPaletteCount = count;
  }
  JsonObjectConst tune = in["tune"].as<JsonObjectConst>();
  if (!tune.isNull()) {
    for (const BootTuneField& f : BOOT_TUNE_TABLE) {
      JsonVariantConst v = tune[f.key];
      if (v.is<float>()) bootTune.*(f.value) = constrain(v.as<float>(), f.lo, f.hi);
    }
  }
  if (in["mixedPercent"].is<int>()) bootMixedPercent = constrain(in["mixedPercent"].as<int>(), 0, 100);
  // "" = the board's own color again
  if (in["previewColor"].is<const char*>()) strlcpy(bootPreviewColor, in["previewColor"] | "", sizeof(bootPreviewColor));
  bootTuneTouched = true;
  bootTuneChanged();
  return true;
}
