/* ----------------------------------------------------------------------
   Settings <-> JSON

   The web interface and the files in flash use this JSON.

   Loading old data: every key is optional. A key that is missing (for
   example because the file was saved before the setting existed) simply
   keeps the value it already had. A file is read into fresh settings, so
   missing keys get their default value. Those defaults are chosen to be
   harmless: brightness 100, etc. Every number is also clamped to its allowed range.
   Keys this project does not know are ignored.
------------------------------------------------------------------------- */

#include "settings.h"

// Reads obj[key] as a number into target, only when the key exists.
void readNumber(JsonObjectConst obj, const char* key, uint8_t& target, long minimum, long maximum) {
  if (obj[key].isNull() || !obj[key].is<long>()) return;
  target = (uint8_t)constrain(obj[key].as<long>(), minimum, maximum);
}

void readNumber(JsonObjectConst obj, const char* key, uint16_t& target, long minimum, long maximum) {
  if (obj[key].isNull() || !obj[key].is<long>()) return;
  target = (uint16_t)constrain(obj[key].as<long>(), minimum, maximum);
}

void visualSettingsToJson(const VisualSettings& s, JsonObject out) {
  out["brightness"] = s.brightness;
  out["ditherBits"] = s.ditherBits;
}

void visualSettingsFromJson(JsonObjectConst in, VisualSettings& s) {
  readNumber(in, "brightness", s.brightness, 0, 100);
  readNumber(in, "ditherBits", s.ditherBits, 1, DITHER_BITS_MAX);   // 6 = off
}

void panelSettingsToJson(const PanelSettings& s, JsonObject out) {
  out["panelCount"] = s.panelCount;
  out["panelLayout"] = s.panelLayout;
  out["bitDepth"] = s.bitDepth;
  out["doubleBuffer"] = s.doubleBuffer;
  out["panelBrightness"] = s.panelBrightness;
  out["ditherEnabled"] = s.ditherEnabled;
  out["ditherMode"] = s.ditherMode;
  out["grayscalePalette"] = s.grayscalePalette;
  out["ditherPattern"] = s.ditherPattern;
  out["ditherAmount"] = s.ditherAmount;
  out["ditherRefreshEnabled"] = s.ditherRefreshEnabled;
  out["ditherRefreshFrames"] = s.ditherRefreshFrames;
  out["panelDitherBits"] = s.ditherBits;
  out["gammaMode"] = s.gammaMode;
  out["gamma10"] = s.gamma10;
  out["blackFloor"] = s.blackFloor;
  out["skipPixels"] = s.skipPixels;
  out["vignette"] = s.vignette;
  out["varyColors"] = s.varyColors;
  out["varyHue"] = s.varyHue;
  out["varySaturation"] = s.varySaturation;
  out["varyBrightness"] = s.varyBrightness;
  out["motionEnabled"] = s.motionEnabled;
  out["motionSensitivity"] = s.motionSensitivity;
  out["motionMouseMode"] = s.motionMouseMode;
  out["motionSwapXY"] = s.motionSwapXY;
  out["motionFlipX"] = s.motionFlipX;
  out["motionFlipY"] = s.motionFlipY;
  out["showLastContent"] = s.showLastContent;
}

// Returns true when a setting that needs a reboot (panel count, layout,
// bit depth, double buffer) was changed.
bool panelSettingsFromJson(JsonObjectConst in, PanelSettings& s) {
  PanelSettings before = s;
  readNumber(in, "panelCount", s.panelCount, 1, MAX_PANEL_COUNT);
  readNumber(in, "bitDepth", s.bitDepth, 1, 6);
  readNumber(in, "doubleBuffer", s.doubleBuffer, 0, 1);
  readNumber(in, "panelBrightness", s.panelBrightness, 0, 100);
  readNumber(in, "ditherEnabled", s.ditherEnabled, 0, 1);
  readNumber(in, "ditherMode", s.ditherMode, DITHER_MODE_COLOR, DITHER_MODE_GRAYSCALE);
  readNumber(in, "grayscalePalette", s.grayscalePalette, GRAYSCALE_PALETTE_NEUTRAL, GRAYSCALE_PALETTE_LEGACY);
  readNumber(in, "ditherPattern", s.ditherPattern, 0, DITHER_PATTERN_COUNT - 1);
  readNumber(in, "ditherAmount", s.ditherAmount, 0, 100);
  // older files: "ditherHoldFrames", 0 = still, 1 - 60 = moves every n frames
  if (!in["ditherHoldFrames"].isNull()) {
    uint8_t hold = 0;
    readNumber(in, "ditherHoldFrames", hold, 0, DITHER_MAX_REFRESH_FRAMES);
    s.ditherRefreshEnabled = hold > 0;
    s.ditherRefreshFrames = max(hold, (uint8_t)1);
  }
  readNumber(in, "ditherRefreshEnabled", s.ditherRefreshEnabled, 0, 1);
  readNumber(in, "ditherRefreshFrames", s.ditherRefreshFrames, 1, DITHER_MAX_REFRESH_FRAMES);
  // old files: no keys = bit depth reducer off (6), gamma CIE 1931 (the default)
  readNumber(in, "panelDitherBits", s.ditherBits, 1, DITHER_BITS_MAX);
  readNumber(in, "gammaMode", s.gammaMode, GAMMA_OFF, GAMMA_ADAFRUIT);
  readNumber(in, "gamma10", s.gamma10, 10, 40);
  readNumber(in, "blackFloor", s.blackFloor, 0, 1);   // old files: off
  // skipEnabled / skipAmount / skipOnlyDrawing of older files (coarse pixels, removed) are ignored
  readNumber(in, "skipPixels", s.skipPixels, 1, 16);
  readNumber(in, "vignette", s.vignette, 0, 100);           // old files: off
  readNumber(in, "varyColors", s.varyColors, 0, 1);
  readNumber(in, "varyHue", s.varyHue, 0, 180);
  readNumber(in, "varySaturation", s.varySaturation, 0, 100);
  readNumber(in, "varyBrightness", s.varyBrightness, 0, 100);
  // motion: old files have none of these, they stay off (sensitivity 50)
  readNumber(in, "motionEnabled", s.motionEnabled, 0, 1);
  readNumber(in, "motionSensitivity", s.motionSensitivity, 1, 100);
  readNumber(in, "motionMouseMode", s.motionMouseMode, 0, 1);
  readNumber(in, "motionSwapXY", s.motionSwapXY, 0, 1);
  readNumber(in, "motionFlipX", s.motionFlipX, 0, 1);
  readNumber(in, "motionFlipY", s.motionFlipY, 0, 1);
  readNumber(in, "showLastContent", s.showLastContent, 0, 1);   // old files: no key = on
  if (!in["panelLayout"].isNull()) s.panelLayout = (in["panelLayout"].as<long>() < 0) ? -2 : 2;
  return s.panelCount != before.panelCount || s.bitDepth != before.bitDepth || s.doubleBuffer != before.doubleBuffer
      || s.panelLayout != before.panelLayout;
}
