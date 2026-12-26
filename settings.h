/* ----------------------------------------------------------------------
   Settings shared by every file of the program.

   VisualSettings  - the content brightness and content bit depth. Saved with
                     the last content (last_content.ino).
   PanelSettings   - hardware / global panel setup. Saved once for the device,
                     never inside the content.

   Every setting has a default plus a minimum and maximum. The same numbers
   are used to clamp values coming from the web interface, from saved files
   and from imported files.
------------------------------------------------------------------------- */
#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>

const uint8_t  MATRIX_WIDTH = 64;        // one panel is 64 pixels wide ...
const uint8_t  PIXELS_PER_PANEL = 32;    // ... and 32 pixels tall
const uint8_t  MAX_PANEL_COUNT = 10;
const uint8_t  MAX_DRAWINGS = 32;        // drawings of the pixel editor saved on the board
const uint32_t MAX_DRAWING_BYTES = 160000;   // one saved drawing (its layers, packed by the page)

struct RGBColor {
  uint8_t red = 0;
  uint8_t green = 0;
  uint8_t blue = 0;
  RGBColor() {}
  RGBColor(uint8_t r, uint8_t g, uint8_t b) : red(r), green(g), blue(b) {}
};

// Content bit depth reducer (dither.ino): 1 - 6 bits per channel, 6 = off.
const uint8_t DITHER_BITS_MAX = 6;

/* ---- the content -------------------------------------------------------
   Loading old files: they are read into a fresh VisualSettings, so the
   default written here is ALSO what an old file gets for a key it does not
   contain. When you add a new setting, choose the default that reproduces the
   old behaviour (usually the minimum or maximum: brightness 100, fade 0, ...).
------------------------------------------------------------------------- */
struct VisualSettings {
  // content brightness in percent
  uint8_t  brightness = 100;            // 0 - 100
  // content bit depth, 1 - 6 (6 = off, also for old files); the lower of this and the panel's counts
  uint8_t  ditherBits = DITHER_BITS_MAX;
};

/* ---- once per device --------------------------------------------------
   Loaded like all files: a key missing in /panel.json (saved by an older
   version) gets the default written here.
------------------------------------------------------------------------- */
enum DitherPatternNumber {
  DITHER_BAYER_4 = 0, DITHER_BAYER_8 = 1, DITHER_HALFTONE_8 = 2, DITHER_BLUE_NOISE_16 = 3,
  DITHER_HALFTONE_4 = 4, DITHER_BLUE_NOISE_4 = 5, DITHER_BLUE_NOISE_8 = 6
};
const uint8_t DITHER_PATTERN_COUNT = 7;
// Color = every channel dithered on its own. Grayscale = each pixel becomes
// its gray (luminance), drawn with one of the grayscale palettes below.
enum DitherMode { DITHER_MODE_COLOR = 0, DITHER_MODE_GRAYSCALE = 1 };
// Neutral = red, green and blue always get the same LED power: true grays
// only. Legacy = the 190 level ladder of Noise Fields, where the channels
// may differ by a step: more levels, tinted green / blue / cyan when dark.
enum GrayscalePalette { GRAYSCALE_PALETTE_NEUTRAL = 0, GRAYSCALE_PALETTE_LEGACY = 1 };
const uint8_t DITHER_MAX_REFRESH_FRAMES = 60;
// Gamma in front of the dither: off (linear LED power), CIE 1931 lightness, power law (gamma10 / 10).
// Adafruit: the fixed power 2.8 of Adafruit's LED gamma tables.
enum GammaMode { GAMMA_OFF = 0, GAMMA_CIE1931 = 1, GAMMA_POWER = 2, GAMMA_ADAFRUIT = 3 };
const unsigned long DITHER_FRAME_MS = 33;   // one "frame" of the dither refresh

struct PanelSettings {
  uint8_t panelCount = 2;               // 1 - 10 panels stacked vertically
  // The defaults below (for new boards) are the setup of matrix1814 on 2026-11-18:
  // serpentine, single buffer, dithering off.
  int8_t  panelLayout = -2;             // -2 serpentine (short cables), 2 progressive
  uint8_t bitDepth = 6;                 // 1 - 6; 6 is clean with the patched Protomatter (platformio.ini); saved values are kept
  uint8_t doubleBuffer = 1;             // 1 = draw in the background, then swap (no tearing, twice the RAM)
  uint8_t panelBrightness = 70;         // 0 - 100, master: hardware dimming (LED on time), no dither; new boards: 70

  // dither (see dither.ino)
  uint8_t ditherEnabled = 0;            // 0 = no dither at all, colors are truncated to the panel; new boards and old files without the key: off (until 2026-11-18: on)
  uint8_t ditherMode = DITHER_MODE_COLOR;   // old /panel.json files: color, as before
  uint8_t grayscalePalette = GRAYSCALE_PALETTE_NEUTRAL;
  uint8_t ditherPattern = DITHER_BAYER_8;
  uint8_t ditherAmount = 100;           // 0 - 100 %, 0 = no dither (round to the nearest step)
  uint8_t ditherRefreshEnabled = 0;     // 0 = pattern stands still
  uint8_t ditherRefreshFrames = 1;      // 1 - 60, the pattern moves every n frames
  uint8_t ditherBits = DITHER_BITS_MAX;  // 1 - 6 content bit depth 6 = off (old files: off)
  uint8_t gammaMode = GAMMA_ADAFRUIT;   // Adafruit (2.8)
  uint8_t gamma10 = 22;                 // power law exponent x 10, 10 - 40
  uint8_t blackFloor = 1;               // 1 = a color above 0 is at least the dimmest LED step, never black

  // skip pixels (ditherPicture in dither.ino): only every n-th LED is drawn, the rest
  // stay black, spread evenly over the panel, to save power. 1 = off. Old files: 1, every LED on.
  uint8_t skipPixels = 1;               // 1 - 16

  // vignette (ditherPicture in dither.ino): darker towards the edges of the picture.
  // vignette = how dark the edges get (0 - 100 %, 0 = off)
  uint8_t vignette = 0;

  // color variation of everything on the panels (color_vary.ino): how far hue, saturation and
  // brightness may move from the color. Old files without the keys: off.
  uint8_t varyColors = 0;               // 1 = on
  uint8_t varyHue = 10;                 // 0 - 180 degrees, up and down
  uint8_t varySaturation = 20;          // 0 - 100 % of the color's own saturation
  uint8_t varyBrightness = 30;          // 0 - 100 % of the color's own brightness

  // motion sensor (motion.ino). Old files without the keys: off, sensitivity 50.
  uint8_t motionEnabled = 0;            // 1 = the accelerometer is read: the motion pen of the Pixels tab
  uint8_t motionSensitivity = 50;       // 1 - 100
  uint8_t motionMouseMode = 0;          // 0 = tilt moves the pen (rolls), 1 = tilt points (angle = position)
  uint8_t motionSwapXY = 0;             // how the board sits behind the panels: its x and y swapped,
  uint8_t motionFlipX = 0;              // ... x the other way round,
  uint8_t motionFlipY = 0;              // ... y the other way round

  // last_content.ino: 1 = after the boot animation the board shows again what it showed
  // last (the drawing). Old files without the key: on.
  uint8_t showLastContent = 1;
};

/* ---- the device itself (device_settings.ino), in /device.json --------- */
// name: shown on the page; hostname: the same, as a network name (name.local).
// Missing in old devices: name "matrix", hotspot on, no password.
// The board's own WiFi is called by its id (matrix3479 -> 3479), its password is
// this + the id (matrix3479, defaultPassword() in device_settings.ino);
// Settings > Web page login uses the same id / password for the page.
#define DEFAULT_PASSWORD_PREFIX "matrix"

const int SAVED_WIFI_MAX = 8;
const int HIDDEN_WIFI_MAX = 16;
struct SavedWifi {
  char ssid[33];       // 1 - 32 characters
  char password[64];   // 8 - 63 characters, empty = an open network; never sent out
};
struct DeviceSettings {
  char    name[25] = "matrix";
  char    hostname[25] = "matrix";
  uint8_t hotspotEnabled = 1;           // 1 = open the own network when no known WiFi is found
  char    user[25] = "";                // user + password: the page, the API and OTA ask for them
  char    password[41] = "";            // never sent to the page
  // The WiFi networks entered on the page or over USB, newest first, tried before
  // the ones in secrets.h. Old files with one "wifiSsid" become a list of one.
  SavedWifi wifi[SAVED_WIFI_MAX] = {};
  uint8_t wifiCount = 0;
  // networks (saved or of secrets.h) whose name and IP the start screen does not
  // show. Not in the list, or an old file without it: shown.
  char    hiddenWifi[HIDDEN_WIFI_MAX][33] = {};
  uint8_t hiddenWifiCount = 0;
  // the look of the web page (Settings > Theme), 100 = the theme as it is
  uint8_t uiBrightness = 100;           // 50 - 150 %
  uint8_t uiContrast = 100;             // 50 - 150 %
  uint8_t uiSaturation = 100;           // 0 - 200 %
  uint8_t webLogin = 0;                 // 1 = the page asks for the board id + defaultPassword() (old files: 0, no login)
  char    bootFont[16] = "default";     // the name on the panels while booting: a pixel font name (old files: default 5x7)
  char    bootColor[24] = "white";      // the boot screen's color: a name of boot_defaults.h (white, blue, forest, gold) or mixed; picked by tools/flash.py
                                        // with each new board id, then fixed (old files without it: the board
                                        // picks one at random once and saves it)
};

int bootColorIndex(const char* name);   // hub75.ino: 0 ... count - 1 the boot colors, count = mixed, -1 unknown
const char* pickBootColor();            // hub75.ino: a random one, mixed BOOT_MIXED_PERCENT of the time

/* ---- schedule (schedule.ino), once per device, in /schedule.json ------- */
const uint8_t MAX_SCHEDULE_PERIODS = 8;
const uint8_t SCHEDULE_ALL_DAYS = 0x7F;   // bit 0 = Sunday ... bit 6 = Saturday

struct SchedulePeriod {
  uint8_t dayMask = SCHEDULE_ALL_DAYS;
  uint8_t onHour = 8, onMinute = 0;
  uint8_t offHour = 22, offMinute = 0;
};

struct ScheduleSettings {
  uint8_t enabled = 0;                  // off = the panel is always on (also for old devices)
  uint8_t periodCount = 1;              // 1 - 8, the panel is on while any of them is active
  SchedulePeriod periods[MAX_SCHEDULE_PERIODS];
  uint8_t offPixelEnabled = 0;          // 1 = a pixel pulses now and then while off
  uint8_t offPixelCorner = 0;           // 0 top left, 1 top right, 2 bottom left, 3 bottom right
  char    timezone[48] = "CET-1CEST,M3.5.0,M10.5.0/3";   // POSIX TZ: Vienna, Berlin, Paris
};

// One color channel, ready for the panel: the two nearest panel steps
// (as RGB565 field values) and how far (0 - 63) the wanted power lies
// from the lower towards the upper one.
struct DitherChannel {
  uint8_t low = 0;
  uint8_t high = 0;
  uint8_t fraction = 0;
};

// One gray of the legacy palette, ready for the panel: the two nearest
// palette levels as whole RGB565 words, and the fraction (0 - 63) between.
struct LegacyGray {
  uint16_t low = 0;
  uint16_t high = 0;
  uint8_t fraction = 0;
};

struct DitherColor {
  DitherChannel red, green, blue;
};

// Content bit depth reduced (dither.ino): the two coarse levels around a value,
// each ready for the panel, and f1 = 0 - 63 from the lower towards the upper.
struct ReducedChannel { uint8_t f1; DitherChannel c[2]; };
struct ReducedLegacy { uint8_t f1; LegacyGray g[2]; };

// The brightness steps the panel can show for one channel (dither.ino).
struct ChannelSteps {
  uint8_t  count;
  uint16_t power[64];   // LED power of each step, 0 - 65535
  uint8_t  field[64];   // value written into the RGB565 field for that step
};

extern VisualSettings visualSettings;
extern PanelSettings panelSettings;

// Changes with every setting of the color variation, 0 = off (a still picture is shown again then).
inline uint32_t colorVaryKey() {
  const PanelSettings& s = panelSettings;
  if (!s.varyColors || !(s.varyHue | s.varySaturation | s.varyBrightness)) return 0;
  return 0x1000000UL | ((uint32_t)s.varyHue << 16) | ((uint32_t)s.varySaturation << 8) | s.varyBrightness;
}
extern ScheduleSettings scheduleSettings;
extern DeviceSettings deviceSettings;

// number of pixel rows on the whole display
inline uint16_t displayHeight() { return (uint16_t)PIXELS_PER_PANEL * panelSettings.panelCount; }

/* ---- functions living in other tabs ----------------------------------- */
// hub75.ino
bool setupHub75();
extern bool panelFellBack;   // the panels started with safer values than saved (see hub75.ino)
void updateMasterBrightness();
void showBootMessage(const char* status1, const char* status2 = nullptr);
void showWifiSearch();
void showBootPreview(const char* fontName, const char* status1, const char* status2 = nullptr);
bool updateBootPreview();             // loop(): true while the boot font preview is shown
bool updateBootOutro();               // loop(): true while the boot outro plays (first page load)
void askBootOutro();                  // web server: the page was opened
// tools/boot_admin.py: try the boot screen's values live (POST /boot/tune, /boot/show)
void bootTuneToJson(JsonObject out);
bool bootTuneFromJson(JsonObjectConst in, String& error);
bool startBootTest(const char* mode, const char* fontName, const char* line1, const char* line2,
                   bool newStar, long waitMs, int page, int colorsText);   // mode: off screen outro loop colors
void updateBootStar();                // the twinkling star under the boot name (2 panels only)
void blankDisplay();
bool bootScreenIsShown();             // the boot screen (or its outro) is still on the panels
void endBootScreen();                 // the boot screen is over: its 60 % brightness ends
void showSinglePixel(int x, int y, uint16_t color);
void showDisplay();
uint16_t* displayPixels();
int displayPixelHeight();

// dither.ino
void setupDitherSteps(uint8_t runningBitDepth);
uint32_t combinedBrightness();
DitherColor ditherColorFor(uint8_t red, uint8_t green, uint8_t blue, uint32_t brightness);
void ditherPicture(const uint8_t* rgb, int pictureWidth, int height, uint16_t* buffer, int skipEvery, uint32_t brightness);
bool ditherIsGrayscale();
void buildLegacyGrayscalePalette();
uint8_t grayOf(uint8_t red, uint8_t green, uint8_t blue);
bool updateDitherFrame();
// color_vary.ino: the picture with the color variation, or the picture itself when it is off
const uint8_t* variedPicture(const uint8_t* rgb, int width, int height);
uint32_t currentDitherVersion();
uint16_t ditheredPixel(const DitherColor& color, int x, int y);

// storage.ino
void setupStorage();
bool readJsonFile(const char* path, JsonDocument& doc);
bool writeJsonFile(const char* path, const JsonDocument& doc);
bool savePanelSettings();   // false: not written (storage full or not mounted)
void loadPanelSettings();
void loadDeviceSettings();
void saveDeviceSettings();
void makeHostname(const char* name, char* hostname, size_t size);
bool deviceHasPassword();

// Matrix.ino: the lock the show (loop(), core 1) and the web task (core 0) take turns with
void stateLockTake();
void stateLockGive();
void pauseUnlocked(uint32_t ms);      // loop() only: a pause in which the web task can work
uint32_t takeLongestLockWaitMs();
// StateLock lock;  = locked until the end of the { } block it stands in
struct StateLock {
  StateLock() { stateLockTake(); }
  ~StateLock() { stateLockGive(); }
  StateLock(const StateLock&) = delete;
  StateLock& operator=(const StateLock&) = delete;
};

// settings_json.ino
void readNumber(JsonObjectConst obj, const char* key, uint8_t& target, long minimum, long maximum);
void readNumber(JsonObjectConst obj, const char* key, uint16_t& target, long minimum, long maximum);
void visualSettingsToJson(const VisualSettings& settings, JsonObject out);
void visualSettingsFromJson(JsonObjectConst in, VisualSettings& settings);
void panelSettingsToJson(const PanelSettings& settings, JsonObject out);
bool panelSettingsFromJson(JsonObjectConst in, PanelSettings& settings);

// pixel_image.ino: the picture of the pixel editor (Pixels tab)
bool pixelImageIsShown();
void showPixelImage();
void hidePixelImage();
void redrawPixelImage();
void updatePixelImage();
bool writePixelImage(int x, int y, int w, int h, const String& base64, String& error);
void pixelImageStatusToJson(JsonObject out);
void loadDrawingNames();
bool savePixelImageFile(const char* path);   // the picture as shown, raw RGB (last_content.ino)
bool loadPixelImageFile(const char* path);
uint32_t pixelImageVersion();
void takePixelPresentTimes(uint32_t& count, float& presentMs, float& showMs, float& maxMs);   // [CORES], since the last call
bool applyPixelStreamFrame(const uint8_t* frame, size_t length, const char*& error);   // a frame of the stream

// pixel_stream.cpp: the live stream of the pixel editor (WebSocket), POST /image stays as the fallback
const uint16_t STREAM_PORT = 81;
void startPixelStream();                   // POST /image/stream: the page opened Pixels
void pixelStreamToJson(JsonObject out);    // /state: port, and the token once it runs
uint32_t pixelStreamStackLeft();           // [CORES]: the least stack its task had left (0 = no frame yet)
bool loginActive();                        // device_settings.ino: a login is set
bool loginRequired();                      // device_settings.ino: ... and asked for now (only on the own WiFi)
// saved WiFi networks (device_settings.ino, wifi_setup.ino), usb_console.ino, web_server.ino
bool addSavedWifi(const char* ssid, const char* password, String& error, const char* oldSsid = nullptr);
bool forgetSavedWifi(const char* ssid);
bool wifiShownAtStart(const char* ssid);
bool setWifiShownAtStart(const char* ssid, bool show);   // false: no room left
bool isKnownWifi(const char* ssid);                      // wifi_setup.ino: saved or of secrets.h
void bootStatusLines(String& line1, String& line2);      // ... what the start screen says about the WiFi
void knownWifiToJson(JsonArray out, bool withPrivate);
bool isPrivateWifi(const String& ssid);    // from secrets.h and not saved on the board
void handleUsbConsole();                   // usb_console.ino
void saveAllAndRestart(unsigned long delayMs);   // web_server.ino
bool wifiHotspotIsOn();                    // wifi_setup.ino

// pixel_playback.ino: the board plays the steps of a drawing by itself (also without WiFi)
bool startPixelPlayback(int index);        // the steps of /drawings/<index>.json when it says "auto"
void stopPixelPlayback();
bool updatePixelPlayback();                // loop(): true when the picture changed
bool pixelPlaybackActive();
const uint8_t* pixelPlaybackPicture();     // the picture of the playback, null when none plays
int  currentDrawingIndex();                // the drawing open in the page (saved on the board), or -1
void setCurrentDrawing(int index);

// last_content.ino: what the panels showed last, shown again after a reboot
void noteLastContentChanged();        // new pixels, a brightness change ...: written to flash when quiet
void writeLastContentWhenQuiet();     // loop()
bool writeLastContentNow();           // Save settings, reboot: without waiting; false: not written
void loadLastContentAtStartup();      // setup()
void updateLastContentAtStartup();    // loop(): ends the boot screen, then starts the content
void drawingListToJson(JsonArray out);
int  saveDrawing(const String& text, String& error);
bool readDrawing(int index, String& text);
bool deleteDrawing(int index);

// motion.ino
void updateMotion();
void updateButtons();
bool motionIsOn();
void levelMotionHere();
void drawMotionCursor(uint16_t* buffer, int height);
bool motionCursorMoved();
void motionStatusToJson(JsonObject out);

// schedule.ino
void loadScheduleSettings();
bool saveScheduleSettingsNow();   // true: on flash (also when nothing changed)
void setupClock();
bool updateSchedule();
bool panelIsScheduledOff();
void scheduleStatusToJson(JsonObject out);
void changeSchedule(JsonObjectConst in);

// wifi_setup.ino / ota.ino / web_server.ino
void setupWifi();
void setupOta();
void handleOta();
void setupWebServer();
void handleWebServer();
void requestRestart(unsigned long delayMs);
bool restartIsDue();

