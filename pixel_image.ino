/* ----------------------------------------------------------------------
   PIXEL IMAGE  -  the picture of the pixel editor (the "Pixels" tab of the page)

   The pixel editor runs in the browser: layers, brushes, fill, blur ... are
   all done there. The page puts its layers together into one RGB picture
   and sends only the part that changed: over the live stream (pixel_stream.cpp,
   a WebSocket on port 81: a rectangle or only the changed pixels, raw RGB) or,
   when that is not open, as POST /image (a rectangle of RGB as base64). It lands here in imageRgb (MATRIX_WIDTH x panel height, 3 bytes a
   pixel) and goes to the panels dithered to the
   real LED power at the content brightness (dither.ino).

   Hiding the picture gives the panels back to the waiting screen.

   The page also keeps drawings on the board: every drawing is one file
   /drawings/<number>.json, written as the page sent it (its layers, packed
   by the page). The board only reads the "name" out of it.
------------------------------------------------------------------------- */

#include <LittleFS.h>
#include <mbedtls/base64.h>
#include "settings.h"

static uint8_t* imageRgb = nullptr;      // MATRIX_WIDTH x MAX_PANEL_COUNT * PIXELS_PER_PANEL, RGB
static bool imageShown = false;
static bool imageChanged = false;        // new pixels arrived: present on the next loop
static uint32_t imagePresentedBrightness = 0xFFFFFFFF;
static uint32_t imagePresentedDither = 0;
static uint32_t imageVersion = 0;        // counts every change, the page shows it

static const size_t IMAGE_BYTES = (size_t)MATRIX_WIDTH * MAX_PANEL_COUNT * PIXELS_PER_PANEL * 3;

static bool ensureImageBuffer() {
  if (imageRgb) return true;
  imageRgb = (uint8_t*)heap_caps_calloc(1, IMAGE_BYTES, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  if (!imageRgb) imageRgb = (uint8_t*)calloc(1, IMAGE_BYTES);
  return imageRgb != nullptr;
}

bool pixelImageIsShown() { return imageShown; }

// The panels show the picture of the pixel editor (Pixels tab).
void showPixelImage() {
  if (!ensureImageBuffer()) return;
  if (!imageShown) {
    imageShown = true;
    imagePresentedBrightness = 0xFFFFFFFF;   // present on the next loop
    noteLastContentChanged();
  }
}

// Back to the waiting screen.
void hidePixelImage() {
  stopPixelPlayback();
  if (!imageShown) return;
  imageShown = false;
  blankDisplay();
  noteLastContentChanged();
}

// After the schedule's off period, a boot test ...: present it again
void redrawPixelImage() {
  imagePresentedBrightness = 0xFFFFFFFF;
}

// the [CORES] line: how often and how long the picture was presented (dither + show)
static uint64_t pixelPresentUsSum = 0, pixelShowUsSum = 0;
static uint32_t pixelPresents = 0, pixelPresentUsMax = 0;

void takePixelPresentTimes(uint32_t& count, float& presentMs, float& showMs, float& maxMs) {
  count = pixelPresents;
  presentMs = pixelPresents ? pixelPresentUsSum / 1000.0f / pixelPresents : 0;
  showMs = pixelPresents ? pixelShowUsSum / 1000.0f / pixelPresents : 0;
  maxMs = pixelPresentUsMax / 1000.0f;
  pixelPresentUsSum = pixelShowUsSum = 0;
  pixelPresents = pixelPresentUsMax = 0;
}

static void presentPixelImage() {
  uint32_t startedAtUs = micros();
  uint16_t* buffer = displayPixels();
  const uint8_t* picture = pixelPlaybackPicture();   // the steps playing (pixel_playback.ino), or the drawing
  if (!picture) picture = imageRgb;
  if (!picture || !buffer || panelIsScheduledOff()) return;
  uint32_t brightness = combinedBrightness();
  ditherPicture(variedPicture(picture, MATRIX_WIDTH, displayPixelHeight()), MATRIX_WIDTH, displayPixelHeight(), buffer, panelSettings.skipPixels, brightness);
  drawMotionCursor(buffer, displayPixelHeight());   // the motion pen (motion.ino)
  uint32_t showStartedAtUs = micros();
  showDisplay();
  uint32_t doneAtUs = micros();
  pixelShowUsSum += doneAtUs - showStartedAtUs;
  pixelPresentUsSum += doneAtUs - startedAtUs;
  if (doneAtUs - startedAtUs > pixelPresentUsMax) pixelPresentUsMax = doneAtUs - startedAtUs;
  pixelPresents++;
  imagePresentedBrightness = brightness;
  imagePresentedDither = currentDitherVersion();
  imageChanged = false;
}

// loop(): only when something changed (new pixels, brightness, a moving dither)
void updatePixelImage() {
  if (updatePixelPlayback()) imageChanged = true;
  if (imageChanged || combinedBrightness() != imagePresentedBrightness
      || currentDitherVersion() != imagePresentedDither || motionCursorMoved()) presentPixelImage();
}

// Every rectangle (POST /image and the stream): each value on its own first, then the
// far edge as a difference: x + w could overflow for huge numbers sent by hand and pass
// the check (memcpy far outside the picture)
static bool rectFits(int x, int y, int w, int h, int height) {
  return w > 0 && h > 0 && x >= 0 && y >= 0 && w <= MATRIX_WIDTH && h <= height
      && x <= MATRIX_WIDTH - w && y <= height - h;
}

static bool readyForPixels(const char*& error) {
  if (displayPixelHeight() <= 0) { error = "the panels did not start"; return false; }
  if (!ensureImageBuffer()) { error = "no memory for the picture"; return false; }
  return true;
}

static void copyRows(int x, int y, int w, int h, const uint8_t* rgb) {
  for (int row = 0; row < h; row++) {
    memcpy(imageRgb + ((size_t)(y + row) * MATRIX_WIDTH + x) * 3, rgb + (size_t)row * w * 3, (size_t)w * 3);
  }
}

// new pixels: someone draws, so the steps end and the drawing is shown
static void pixelsWritten() {
  stopPixelPlayback();
  imageChanged = true;
  imageVersion++;
  noteLastContentChanged();
}

// A rectangle of the picture, RGB rows as base64. False + message when it does not fit.
bool writePixelImage(int x, int y, int w, int h, const String& base64, String& error) {
  const char* problem = nullptr;
  if (!readyForPixels(problem)) { error = problem; return false; }
  int height = displayPixelHeight();
  if (!rectFits(x, y, w, h, height)) {
    error = "the rectangle is outside the panels (" + String(MATRIX_WIDTH) + " x " + String(height) + ")";
    return false;
  }
  size_t expected = (size_t)w * h * 3;
  uint8_t* rgb = (uint8_t*)malloc(expected + 4);
  if (!rgb) { error = "no memory"; return false; }
  size_t length = 0;
  int result = mbedtls_base64_decode(rgb, expected + 4, &length, (const unsigned char*)base64.c_str(), base64.length());
  if (result != 0 || length != expected) {
    free(rgb);
    error = "the pixels do not match the rectangle";
    return false;
  }
  copyRows(x, y, w, h, rgb);
  free(rgb);
  pixelsWritten();
  return true;
}

static inline int u16At(const uint8_t* p) { return p[0] | (p[1] << 8); }

/* A frame of the live stream (pixel_stream.cpp), raw bytes, numbers 2 bytes low byte first:
     'R' x y w h, then the w x h pixels as RGB rows          (a rectangle)
     'S' then runs of changed pixels: y x n, then n RGB pixels, as many runs as fit
   The whole frame is checked before anything is copied: a broken one changes nothing.
   The page sends whichever of the two is smaller. Shows the picture on the panels. */
bool applyPixelStreamFrame(const uint8_t* frame, size_t length, const char*& error) {
  if (!readyForPixels(error)) return false;
  int height = displayPixelHeight();
  if (length >= 9 && frame[0] == 'R') {
    int x = u16At(frame + 1), y = u16At(frame + 3), w = u16At(frame + 5), h = u16At(frame + 7);
    if (!rectFits(x, y, w, h, height)) { error = "the rectangle is outside the panels"; return false; }
    if (length != 9 + (size_t)w * h * 3) { error = "the pixels do not match the rectangle"; return false; }
    copyRows(x, y, w, h, frame + 9);
  } else if (length >= 1 + 6 + 3 && frame[0] == 'S') {
    for (size_t at = 1; at < length; ) {
      if (length - at < 6) { error = "a broken run of pixels"; return false; }
      int y = u16At(frame + at), x = u16At(frame + at + 2), n = u16At(frame + at + 4);
      at += 6;
      if (!rectFits(x, y, n, 1, height) || length - at < (size_t)n * 3) { error = "a run of pixels is outside the panels"; return false; }
      at += (size_t)n * 3;
    }
    for (size_t at = 1; at < length; ) {
      int y = u16At(frame + at), x = u16At(frame + at + 2), n = u16At(frame + at + 4);
      copyRows(x, y, n, 1, frame + at + 6);
      at += 6 + (size_t)n * 3;
    }
  } else {
    error = "not a frame of pixels";
    return false;
  }
  pixelsWritten();
  showPixelImage();
  return true;
}

uint32_t pixelImageVersion() { return imageVersion; }

/* ---- the picture as a file (last_content.ino) ----
   "PXL1", width and height (2 bytes each, low byte first), then the rows as RGB. */
bool savePixelImageFile(const char* path) {
  int height = displayPixelHeight();
  if (!imageRgb || height <= 0) return false;
  File file = LittleFS.open(path, "w");
  if (!file) return false;
  uint8_t head[8] = {'P', 'X', 'L', '1', (uint8_t)(MATRIX_WIDTH & 255), (uint8_t)(MATRIX_WIDTH >> 8),
                     (uint8_t)(height & 255), (uint8_t)(height >> 8)};
  size_t bytes = (size_t)MATRIX_WIDTH * height * 3;
  bool ok = file.write(head, sizeof(head)) == sizeof(head) && file.write(imageRgb, bytes) == bytes;
  file.close();
  if (!ok) LittleFS.remove(path);
  return ok;
}

// A picture of other panels (panel count changed since) is cut or filled black at the bottom.
bool loadPixelImageFile(const char* path) {
  int height = displayPixelHeight();
  if (height <= 0 || !ensureImageBuffer()) return false;
  File file = LittleFS.open(path, "r");
  if (!file) return false;
  uint8_t head[8];
  bool ok = file.read(head, sizeof(head)) == sizeof(head) && memcmp(head, "PXL1", 4) == 0;
  int width = head[4] | (head[5] << 8), rows = head[6] | (head[7] << 8);
  ok = ok && width == MATRIX_WIDTH && rows > 0;
  if (ok) {
    memset(imageRgb, 0, IMAGE_BYTES);
    size_t bytes = (size_t)MATRIX_WIDTH * min(rows, height) * 3;
    ok = file.read(imageRgb, bytes) == bytes;
  }
  file.close();
  if (ok) { imageChanged = true; imageVersion++; }
  return ok;
}

void pixelImageStatusToJson(JsonObject out) {
  out["shown"] = imageShown;
  out["width"] = MATRIX_WIDTH;
  out["height"] = displayPixelHeight();
  out["version"] = imageVersion;
}

/* ---- drawings saved on the board ------------------------------------- */

static const char* DRAWING_FOLDER = "/drawings";
static String drawingNames[MAX_DRAWINGS];   // "" = this number is free

static String drawingPath(int index) { return String(DRAWING_FOLDER) + "/" + String(index) + ".json"; }

// only the name, the layers are not read
static String readDrawingName(Stream& file) {
  JsonDocument filter;
  filter["name"] = true;
  JsonDocument doc;
  if (deserializeJson(doc, file, DeserializationOption::Filter(filter))) return "";
  String name = doc["name"] | "Untitled";
  return name.length() ? name : String("Untitled");
}

// at startup (setup(), before the web task): the names stay in RAM
void loadDrawingNames() {
  if (!LittleFS.exists(DRAWING_FOLDER)) LittleFS.mkdir(DRAWING_FOLDER);
  for (int i = 0; i < MAX_DRAWINGS; i++) {
    drawingNames[i] = "";
    File file = LittleFS.open(drawingPath(i), "r");
    if (!file) continue;
    drawingNames[i] = readDrawingName(file);
    file.close();
  }
}

void drawingListToJson(JsonArray out) {
  for (int i = 0; i < MAX_DRAWINGS; i++) {
    if (drawingNames[i].length() == 0) continue;
    JsonObject drawing = out.add<JsonObject>();
    drawing["index"] = i;
    drawing["name"] = drawingNames[i];
  }
}

// The page's drawing as it sent it (a JSON object with "name"). Saving under a
// name that already exists replaces that drawing. The number, or -1 + error.
int saveDrawing(const String& text, String& error) {
  if (text.length() > MAX_DRAWING_BYTES) {
    error = "the drawing is too big for the board (" + String((unsigned)text.length() / 1024) + " KB, at most "
          + String((unsigned)(MAX_DRAWING_BYTES / 1024)) + " KB): fewer layers, or Download it as a file";
    return -1;
  }
  JsonDocument filter;
  filter["name"] = true;
  JsonDocument doc;
  if (deserializeJson(doc, text, DeserializationOption::Filter(filter)) || !doc.is<JsonObject>()) {
    error = "not a drawing";
    return -1;
  }
  String name = doc["name"] | "";
  name.trim();
  if (name.length() == 0) { error = "the drawing needs a name"; return -1; }

  int index = -1;
  for (int i = 0; i < MAX_DRAWINGS && index < 0; i++) if (drawingNames[i] == name) index = i;
  bool replaces = index >= 0;
  for (int i = 0; i < MAX_DRAWINGS && index < 0; i++) if (drawingNames[i].length() == 0) index = i;
  if (index < 0) { error = "the board is full - delete a drawing first"; return -1; }

  // keep some room for settings
  size_t oldSize = 0;
  if (replaces) { File old = LittleFS.open(drawingPath(index), "r"); if (old) { oldSize = old.size(); old.close(); } }
  size_t freeBytes = LittleFS.totalBytes() - LittleFS.usedBytes() + oldSize;
  if (text.length() + 64 * 1024 > freeBytes) { error = "not enough room on the board - delete a drawing first"; return -1; }

  File file = LittleFS.open(drawingPath(index), "w");
  if (!file) { error = "could not write the flash"; return -1; }
  size_t written = file.print(text);
  file.close();
  if (written != text.length()) {
    LittleFS.remove(drawingPath(index));
    drawingNames[index] = "";
    error = "could not write the whole drawing";
    return -1;
  }
  drawingNames[index] = name;
  setCurrentDrawing(index);   // the drawing that is open: its steps play on startup
  return index;
}

bool readDrawing(int index, String& text) {
  if (index < 0 || index >= MAX_DRAWINGS || drawingNames[index].length() == 0) return false;
  File file = LittleFS.open(drawingPath(index), "r");
  if (!file) return false;
  text = file.readString();
  file.close();
  return text.length() > 0;
}

bool deleteDrawing(int index) {
  if (index < 0 || index >= MAX_DRAWINGS || drawingNames[index].length() == 0) return false;
  drawingNames[index] = "";
  if (currentDrawingIndex() == index) setCurrentDrawing(-1);
  return LittleFS.remove(drawingPath(index));
}
