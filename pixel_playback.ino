/* ----------------------------------------------------------------------
   PIXEL PLAYBACK  -  the board replays a drawing's steps by itself

   Settings > Panels > "Show last content on startup" brings the last drawing
   back after a reboot. When that drawing was saved on the board with
   "Start playback on startup" on (Pixels > Playback), the board also plays its
   steps again, without WiFi and without the page, with the Playback settings
   saved in the drawing (speed, as drawn, loop, direction).

   The steps are read from /drawings/<n>.json ("steps" and "playback" only, the
   layers are skipped):
     steps.base    the first picture (runs: count - 1, r, g, b ... as base64)
     steps.diffs   [x, y, w, h, runs, action, dt, penX, penY, end] a rectangle
                   that changes, dt = ms it took to draw it
   Every step is kept as its packed runs (decoded from base64 once); for the
   way back (Backward, Back and forth) the pixels a step covered are kept too.

   playback.from / playback.to (picture numbers, 0 = the first picture): only that
   part plays. The steps before "from" are drawn into the first picture once and
   not kept, those after "to" are not read. No values (drawings saved before they
   existed) = everything. A part that does not loop stays on its last picture;
   the whole recording ends in the drawing itself.

   It plays into its own picture (playRgb): the finished drawing (imageRgb,
   also /lastImage.rgb) is never touched. A page that draws, the code Play,
   Stop ends the playback, and the drawing is shown again.

   Not on the board (yet): Afterglow, the pen, the tool's name.
------------------------------------------------------------------------- */

#include <LittleFS.h>
#include <mbedtls/base64.h>
#include "settings.h"

static const size_t PLAY_MAX_STEPS = 2000;
static const size_t PLAY_UNDO_CAP = 1024 * 1024;   // bytes for the way back (PSRAM)
// "as drawn", at Speed 4 (same numbers in web/pixel_editor.js):
static const float PLAY_MIN_STROKE = 800;          // a stroke drawn faster is stretched to this
static const float PLAY_MIN_HOLD = 600;            // a finished step stays at least this long

struct PlayStep {
  uint16_t x, y, w, h;
  uint16_t dt;          // ms it took to draw this step
  bool hasDt;
  bool end;             // the picture it makes is a finished step
  uint32_t runsAt;      // in playRuns
  uint32_t runsLen;
  uint32_t undoAt;      // in playUndo (w * h * 3 bytes), when playUndo exists
};

static uint8_t* playRgb = nullptr;      // the picture shown now (as big as imageRgb)
static uint8_t* playBase = nullptr;     // the first picture
static uint8_t* playRuns = nullptr;     // the packed rectangles of all steps
static uint8_t* playUndo = nullptr;     // what each step covered before (null: too much)
static PlayStep* playSteps = nullptr;
static int playCount = 0;               // steps; pictures = steps + 1 (0 = first)
static int playPos = 0;                 // the picture shown now
static int playDir = 1;
static bool playTurned = false;
static bool playActive = false;
static bool playPart = false;           // only a part plays (from / to)
static bool playEnded = false;          // the part is over: its last picture stays
static bool playChanged = false;        // playRgb changed: present
static unsigned long playNextAtMs = 0;
static int playSpeed = 4, playDirection = 0;   // 0 forward, 1 backward, 2 back and forth
static bool playRealtime = true, playLoop = false;
static int playDrawing = -1;            // /drawings/<n>.json that is playing, or shown last
static int playDrawingIndex = -1;       // the drawing that is open in the page (kept in lastContent.json)

static int playWidth = 0, playHeight = 0;   // the size of the steps' pictures

static void* playAlloc(size_t bytes) {
  void* p = heap_caps_malloc(bytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  return p ? p : malloc(bytes);
}

// ArduinoJson with its strings in PSRAM: the steps are up to 80 KB of base64
struct PlayJsonAllocator : ArduinoJson::Allocator {
  void* allocate(size_t size) override { return playAlloc(size); }
  void deallocate(void* ptr) override { free(ptr); }
  void* reallocate(void* ptr, size_t newSize) override {
    void* p = heap_caps_realloc(ptr, newSize, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    return p ? p : realloc(ptr, newSize);
  }
};

// The Playback settings as the page has them now (speed, as drawn, loop, direction), for the
// open drawing: they win over the ones saved in its file, so changing "Loop" is enough
// (no new Save needed). Kept in /lastContent.json; a different drawing clears them.
static bool playSetOn = false;
static int playSetSpeed = 4, playSetRealtime = 1, playSetLoop = 0, playSetDirection = 0;

void setPlaybackSettings(int speed, int realtime, int loop, int direction) {
  playSetOn = true;
  playSetSpeed = constrain(speed, 1, 30);
  playSetRealtime = realtime ? 1 : 0;
  playSetLoop = loop ? 1 : 0;
  playSetDirection = constrain(direction, 0, 2);
  noteLastContentChanged();
}
bool playbackSettingsOn() { return playSetOn; }
int playbackSettingsSpeed() { return playSetSpeed; }
int playbackSettingsRealtime() { return playSetRealtime; }
int playbackSettingsLoop() { return playSetLoop; }
int playbackSettingsDirection() { return playSetDirection; }

int currentDrawingIndex() { return playDrawingIndex; }

void setCurrentDrawing(int index) {
  if (index < -1 || index >= MAX_DRAWINGS) index = -1;
  if (index == playDrawingIndex) return;
  playDrawingIndex = index;
  playSetOn = false;
  noteLastContentChanged();
}

bool pixelPlaybackActive() { return playActive; }
const uint8_t* pixelPlaybackPicture() { return playActive ? playRgb : nullptr; }

static void freePlayback() {
  playActive = false;
  free(playRgb); free(playBase); free(playRuns); free(playUndo); free(playSteps);
  playRgb = playBase = playRuns = playUndo = nullptr;
  playSteps = nullptr;
  playCount = 0;
}

// Ends the playback; the drawing (imageRgb) is shown again.
void stopPixelPlayback() {
  if (!playRgb && !playActive) return;
  bool was = playActive;
  freePlayback();
  if (was) redrawPixelImage();
}

// The packed runs fill exactly w * h pixels?
static bool runsFit(const uint8_t* runs, size_t len, size_t pixels) {
  if (len == 0 || len % 4) return false;
  size_t total = 0;
  for (size_t k = 0; k < len; k += 4) total += (size_t)runs[k] + 1;
  return total == pixels;
}

// the picture of the steps (dw x dh) -> playRgb (the panels): a rectangle of runs.
// save != null: the pixels it covers go there first (w * h * 3 bytes).
static void playApplyRuns(const uint8_t* runs, size_t len, int x, int y, int w, int h, uint8_t* save) {
  int rows = displayPixelHeight();
  size_t p = 0, n = (size_t)w * h;
  for (size_t k = 0; k + 3 < len && p < n; k += 4) {
    size_t run = (size_t)runs[k] + 1;
    for (size_t m = 0; m < run && p < n; m++, p++) {
      int px = x + (int)(p % w), py = y + (int)(p / w);
      uint8_t* at = (px < MATRIX_WIDTH && py < rows) ? playRgb + ((size_t)py * MATRIX_WIDTH + px) * 3 : nullptr;
      if (save) { for (int c = 0; c < 3; c++) save[p * 3 + c] = at ? at[c] : 0; }
      if (at) { at[0] = runs[k + 1]; at[1] = runs[k + 2]; at[2] = runs[k + 3]; }
    }
  }
}

static void playApplyStep(int i) {
  const PlayStep& s = playSteps[i];
  playApplyRuns(playRuns + s.runsAt, s.runsLen, s.x, s.y, s.w, s.h, nullptr);
}

static void playUndoStep(int i) {
  const PlayStep& s = playSteps[i];
  int rows = displayPixelHeight();
  const uint8_t* before = playUndo + s.undoAt;
  for (int row = 0; row < s.h; row++) {
    int py = s.y + row;
    if (py >= rows) break;
    for (int col = 0; col < s.w; col++) {
      int px = s.x + col;
      if (px >= MATRIX_WIDTH) break;
      memcpy(playRgb + ((size_t)py * MATRIX_WIDTH + px) * 3, before + ((size_t)row * s.w + col) * 3, 3);
    }
  }
}

// the picture number pos on the panels
static void playSeek(int pos) {
  pos = constrain(pos, 0, playCount);
  if (pos == playPos) return;
  if (pos == 0) { memcpy(playRgb, playBase, (size_t)MATRIX_WIDTH * MAX_PANEL_COUNT * PIXELS_PER_PANEL * 3); playPos = 0; }
  else if (pos < playPos && playUndo) { while (playPos > pos) { playUndoStep(playPos - 1); playPos--; } }
  else if (pos < playPos) { memcpy(playRgb, playBase, (size_t)MATRIX_WIDTH * MAX_PANEL_COUNT * PIXELS_PER_PANEL * 3); playPos = 0; }
  while (playPos < pos) { playApplyStep(playPos); playPos++; }
  playChanged = true;
}

// picture n is a finished step (0 = the first; steps without timing: each one is)
static bool playEndsStep(int n) { return n <= 0 || playSteps[n - 1].end; }

// ms it took to draw picture n (>= 1): at least 40, long pauses cut to 600
static float playDrawnMs(int n) {
  const PlayStep& s = playSteps[n - 1];
  return s.hasDt ? (float)constrain((int)s.dt, 40, 600) : 250.0f;
}

// ms added before picture k when its stroke is shorter than PLAY_MIN_STROKE (spread evenly)
static float playStretch(int k) {
  int first = k, end = k;
  while (first > 0 && !playEndsStep(first - 1)) first--;
  while (end < playCount && !playEndsStep(end)) end++;
  if (k == first || end == first) return 0;
  float sum = 0;
  for (int i = first + 1; i <= end; i++) sum += playDrawnMs(i);
  return max(0.0f, PLAY_MIN_STROKE - sum) / (end - first);
}

// ms before the next picture, like the page: as long as it took to draw (Speed 4 = as drawn),
// quick strokes and finished steps long enough to be seen; or 1000 / Speed
static unsigned long playDelay() {
  unsigned long fixed = 1000UL / max(playSpeed, 1);
  // 1 s hold at the first and last picture when it loops or turns round
  if ((playLoop || playDirection == 2) && (playPos == 0 || playPos == playCount)) fixed += 1000;
  unsigned long hold = fixed - 1000UL / max(playSpeed, 1);
  if (!playRealtime) return fixed;
  int dir = playDirection == 1 ? -1 : playDirection == 2 ? playDir : 1;
  int next = dir > 0 ? playPos + 1 : playPos;        // the picture whose timing counts
  if (next < 1 || next > playCount) return fixed;
  float ms = playDrawnMs(next) + playStretch(next);
  if (playEndsStep(playPos)) ms = max(ms, PLAY_MIN_HOLD);
  return (unsigned long)(ms * 4 / max(playSpeed, 1)) + hold;
}

// the next picture in the direction; false at the end (no loop)
static bool playAdvance() {
  if (playDirection == 2) {
    int next = playPos + playDir;
    if (next < 0 || next > playCount) {
      if (!playLoop && playTurned) return false;
      playDir = -playDir;
      playTurned = true;
      next = playPos + playDir;
    }
    playSeek(next);
    return true;
  }
  int step = playDirection == 1 ? -1 : 1;
  int next = playPos + step;
  if (next < 0 || next > playCount) {
    if (!playLoop) return false;
    next = step > 0 ? 0 : playCount;
  }
  playSeek(next);
  return true;
}

// loop(): the next step when it is due. True when the picture changed.
bool updatePixelPlayback() {
  if (!playActive) return false;
  if (!playEnded && millis() >= playNextAtMs) {
    if (!playAdvance()) {
      if (!playPart) { stopPixelPlayback(); return true; }
      playEnded = true;   // not the finished drawing: it was left out on purpose
    }
    playNextAtMs = millis() + playDelay();
  }
  bool changed = playChanged;
  playChanged = false;
  return changed;
}

// Plays the steps of /drawings/<index>.json (always on startup; drawings saved before the Playback settings use the defaults).
// False: nothing to play (no steps, not on, steps of other panels ...).
bool startPixelPlayback(int index) {
  stopPixelPlayback();
  if (index < 0 || index >= MAX_DRAWINGS) return false;
  File file = LittleFS.open(String("/drawings/") + String(index) + ".json", "r");
  if (!file) return false;

  JsonDocument filter;
  filter["steps"] = true;
  filter["playback"] = true;
  PlayJsonAllocator allocator;
  JsonDocument doc(&allocator);
  DeserializationError error = deserializeJson(doc, file, DeserializationOption::Filter(filter));
  file.close();
  if (error) { Serial.printf("[WARN] playback: drawing %d: %s\n", index, error.c_str()); return false; }

  JsonObjectConst pb = doc["playback"].as<JsonObjectConst>();
  JsonObjectConst steps = doc["steps"].as<JsonObjectConst>();
  if (steps.isNull()) return false;   // no steps saved: the drawing just stays
  // the Playback settings of the drawing (missing: speed 4, as drawn, no loop, forward)
  playSpeed = constrain((int)(pb["speed"] | 4), 1, 30);
  playRealtime = (pb["realtime"] | 1) != 0;
  playLoop = (pb["loop"] | 0) != 0;
  String direction = pb["direction"] | "forward";
  playDirection = direction == "backward" ? 1 : direction == "pingpong" ? 2 : 0;
  if (playSetOn && index == playDrawingIndex) {   // changed in the page after the drawing was saved
    playSpeed = playSetSpeed; playRealtime = playSetRealtime != 0;
    playLoop = playSetLoop != 0; playDirection = playSetDirection;
  }

  int rows = displayPixelHeight();
  playWidth = steps["width"] | 0;
  playHeight = steps["height"] | 0;
  JsonArrayConst diffs = steps["diffs"].as<JsonArrayConst>();
  const char* base64 = steps["base"] | "";
  if (rows <= 0 || playWidth != MATRIX_WIDTH || playHeight <= 0 || diffs.isNull() || !diffs.size() || !base64[0]) {
    Serial.println("[WARN] playback: the steps are for other panels or missing");
    return false;
  }

  // the part that plays (same rule as trimBounds() in web/pixel_editor.js)
  int last = min((int)diffs.size(), (int)PLAY_MAX_STEPS);
  int from = pb["from"] | 0, to = pb["to"] | 0;
  if (from < 0 || from >= last) from = 0;
  if (to <= from || to > last) to = last;
  playPart = from > 0 || to < last;
  playEnded = false;

  size_t bufferBytes = (size_t)MATRIX_WIDTH * MAX_PANEL_COUNT * PIXELS_PER_PANEL * 3;
  playRgb = (uint8_t*)playAlloc(bufferBytes);
  playBase = (uint8_t*)playAlloc(bufferBytes);
  playSteps = (PlayStep*)playAlloc(sizeof(PlayStep) * (to - from));
  if (!playRgb || !playBase || !playSteps) { freePlayback(); return false; }
  memset(playRgb, 0, bufferBytes);

  // the first picture
  {
    size_t length = 0;
    mbedtls_base64_decode(nullptr, 0, &length, (const unsigned char*)base64, strlen(base64));
    uint8_t* runs = (uint8_t*)playAlloc(length + 4);
    bool ok = runs != nullptr;
    if (ok) ok = mbedtls_base64_decode(runs, length + 4, &length, (const unsigned char*)base64, strlen(base64)) == 0
                 && runsFit(runs, length, (size_t)playWidth * playHeight);
    if (ok) playApplyRuns(runs, length, 0, 0, playWidth, playHeight, nullptr);
    free(runs);
    if (!ok) { Serial.println("[WARN] playback: the first picture is broken"); freePlayback(); return false; }
  }

  // the steps: all runs in one block (a broken step ends the list there, like the page)
  size_t runsTotal = 0, runsBefore = 0;   // runsBefore: the biggest one before "from" (only drawn, not kept)
  int number = 0;
  for (JsonVariantConst d : diffs) {
    if (number >= to) break;
    const char* text = d.size() >= 5 ? (d[4] | "") : "";
    size_t bytes = strlen(text) / 4 * 3 + 3;
    if (number++ < from) runsBefore = max(runsBefore, bytes);
    else runsTotal += bytes;
  }
  runsTotal = max(runsTotal, runsBefore);
  playRuns = (uint8_t*)playAlloc(runsTotal + 4);
  if (!playRuns) { freePlayback(); return false; }
  size_t runsUsed = 0, undoBytes = 0;
  number = 0;
  for (JsonVariantConst d : diffs) {
    if (number >= to || d.size() < 5) break;
    int x = d[0] | -1, y = d[1] | -1, w = d[2] | 0, h = d[3] | 0;
    if (!(w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= playWidth && y + h <= playHeight)) break;
    const char* text = d[4] | "";
    size_t length = 0;
    if (mbedtls_base64_decode(playRuns + runsUsed, runsTotal + 4 - runsUsed, &length, (const unsigned char*)text, strlen(text)) != 0) break;
    if (!runsFit(playRuns + runsUsed, length, (size_t)w * h)) break;
    if (number++ < from) { playApplyRuns(playRuns + runsUsed, length, x, y, w, h, nullptr); continue; }
    PlayStep& s = playSteps[playCount];
    s.x = x; s.y = y; s.w = w; s.h = h;
    s.hasDt = d.size() >= 10;
    s.dt = s.hasDt ? (uint16_t)constrain((int)(d[6] | 0), 0, 65535) : 0;
    s.end = !s.hasDt || (d[9] | 0) != 0;
    s.runsAt = runsUsed;
    s.runsLen = length;
    s.undoAt = 0;
    runsUsed += length;
    undoBytes += (size_t)w * h * 3;
    playCount++;
  }
  memcpy(playBase, playRgb, bufferBytes);   // the steps before "from" are in it
  doc.clear();   // the JSON is not needed any more: its PSRAM is free again
  if (playCount < 1) { Serial.println("[WARN] playback: no usable steps"); freePlayback(); return false; }

  // the way back: what every step covered before (one pass forward; not when it would be too much)
  if (undoBytes <= PLAY_UNDO_CAP) {
    playUndo = (uint8_t*)playAlloc(undoBytes + 4);
    if (playUndo) {
      size_t at = 0;
      for (int i = 0; i < playCount; i++) {
        PlayStep& s = playSteps[i];
        s.undoAt = at;
        playApplyRuns(playRuns + s.runsAt, s.runsLen, s.x, s.y, s.w, s.h, playUndo + at);
        at += (size_t)s.w * s.h * 3;
      }
    }
  }
  memcpy(playRgb, playBase, bufferBytes);   // playUndo was filled going forward
  playPos = 0;

  // where it starts (as the page's Play does): Backward at the last picture, the others at the first
  playDir = 1;
  playTurned = false;
  playActive = true;
  if (playDirection == 1) playSeek(playCount);
  playDrawing = index;
  playChanged = true;
  playNextAtMs = millis() + 1000 + playDelay();   // 1 s pause before it starts
  Serial.printf("[OK] playback of drawing %d: %d steps, %s%s%s\n", index, playCount,
                playDirection == 1 ? "backward" : playDirection == 2 ? "back and forth" : "forward",
                playLoop ? ", loop" : "", playUndo ? "" : " (no way back kept)");
  return true;
}
