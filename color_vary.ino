/* ----------------------------------------------------------------------
   COLOR VARIATION  -  everything on the panels a little less clean.

   Every pixel's hue, saturation and brightness is moved by a Perlin noise
   that stands still (one noise for each of the three). One switch for the
   whole board (varyColors,
   "vary colors" in the Display module); how much: varyHue, varySaturation,
   varyBrightness. Only the panels show it: the saved drawing keeps its own
   colors.

   Saturation and brightness move by a share of what the color has, so black
   stays black, grays stay gray and the dim end of a trail stays dim.

   Memory: 6 bytes a pixel in the PSRAM, only while it is on.
------------------------------------------------------------------------- */
#include "settings.h"

static int8_t* varyMap = nullptr;       // 3 noises (-127 ... 127) per pixel
static uint8_t* varyPicture = nullptr;  // the varied copy, RGB
static size_t varyPixels = 0;           // the size both were made for
static int varyWidth = 0;

static void freeVary() {
  free(varyMap); free(varyPicture);
  varyMap = nullptr; varyPicture = nullptr;
  varyPixels = 0;
}

static float varyCorner(int ix, int iy, uint32_t seed, float dx, float dy) {
  uint32_t h = (uint32_t)ix * 0x27d4eb2dUL ^ (uint32_t)iy * 0x165667b1UL ^ seed;
  h = (h ^ (h >> 15)) * 0x85ebca6bUL;
  h = (h ^ (h >> 13)) * 0xc2b2ae35UL;
  h ^= h >> 16;
  float angle = (h & 1023) * (6.2831853f / 1024);
  return cosf(angle) * dx + sinf(angle) * dy;
}

// 2D Perlin noise, stretched to use all of -1 ... 1
static float varyNoise(float x, float y, uint32_t seed) {
  int ix = (int)floorf(x), iy = (int)floorf(y);
  float fx = x - ix, fy = y - iy;
  float u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  float a = varyCorner(ix, iy, seed, fx, fy), b = varyCorner(ix + 1, iy, seed, fx - 1, fy);
  float c = varyCorner(ix, iy + 1, seed, fx, fy - 1), d = varyCorner(ix + 1, iy + 1, seed, fx - 1, fy - 1);
  float top = a + (b - a) * u, bottom = c + (d - c) * u;
  return constrain((top + (bottom - top) * v) * 1.9f, -1.0f, 1.0f);
}

static bool prepareVary(int width, int height) {
  size_t pixels = (size_t)width * height;
  if (varyMap && pixels == varyPixels && width == varyWidth) return true;
  freeVary();
  varyMap = (int8_t*)ps_malloc(pixels * 3);
  varyPicture = (uint8_t*)ps_malloc(pixels * 3);
  if (!varyMap || !varyPicture) { freeVary(); return false; }
  varyWidth = width;
  varyPixels = pixels;
  int8_t* out = varyMap;
  for (int y = 0; y < height; y++) {
    for (int x = 0; x < width; x++) {
      for (uint32_t n = 1; n <= 3; n++) *out++ = (int8_t)lroundf(127 * varyNoise(x * 0.35f, y * 0.35f, n * 7919));
    }
  }
  return true;
}

// The picture with the variation, or the picture itself (off, no memory).
const uint8_t* variedPicture(const uint8_t* rgb, int width, int height) {
  if (!colorVaryKey()) { if (varyMap) freeVary(); return rgb; }
  if (!prepareVary(width, height)) return rgb;
  // hue in 1536 steps around the circle, the others in 1/256 of the color's own value; noise / 128
  const int hueSpan = panelSettings.varyHue * 1536 / 360;
  const int satSpan = panelSettings.varySaturation * 256 / 100, brightSpan = panelSettings.varyBrightness * 256 / 100;
  const int8_t* noise = varyMap;
  uint8_t* out = varyPicture;
  int lastR = -1, lastG = -1, lastB = -1, hue = 0, sat = 0, bright = 0;   // equal pixels in a row: converted once
  for (size_t i = 0; i < varyPixels; i++, rgb += 3, out += 3, noise += 3) {
    const int r = rgb[0], g = rgb[1], b = rgb[2];
    if (!(r | g | b)) { out[0] = out[1] = out[2] = 0; continue; }
    if (r != lastR || g != lastG || b != lastB) {
      lastR = r; lastG = g; lastB = b;
      bright = max(r, max(g, b));
      int spread = bright - min(r, min(g, b));
      sat = spread * 255 / bright;
      if (!spread) hue = 0;
      else if (bright == r) hue = (g - b) * 256 / spread;
      else if (bright == g) hue = 512 + (b - r) * 256 / spread;
      else hue = 1024 + (r - g) * 256 / spread;
    }
    int v = constrain(bright + ((bright * brightSpan * noise[2]) >> 15), 1, 255);
    if (!sat) { out[0] = out[1] = out[2] = v; continue; }
    int s = constrain(sat + ((sat * satSpan * noise[1]) >> 15), 0, 255);
    int h = (hue + ((hueSpan * noise[0]) >> 7) + 3072) % 1536;
    int part = h & 255;
    int p = v * (255 - s) / 255, q = v * (65280 - s * part) / 65280, t = v * (65280 - s * (256 - part)) / 65280;
    switch (h >> 8) {
      case 0: out[0] = v; out[1] = t; out[2] = p; break;
      case 1: out[0] = q; out[1] = v; out[2] = p; break;
      case 2: out[0] = p; out[1] = v; out[2] = t; break;
      case 3: out[0] = p; out[1] = q; out[2] = v; break;
      case 4: out[0] = t; out[1] = p; out[2] = v; break;
      default: out[0] = v; out[1] = p; out[2] = q; break;
    }
  }
  return varyPicture;
}
