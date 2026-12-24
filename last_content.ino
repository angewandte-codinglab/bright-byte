/* ----------------------------------------------------------------------
   LAST CONTENT  -  after a reboot the panels show again what they showed last

   Settings > Panels > "Show last content on startup" (panelSettings.showLastContent).

     /lastContent.json  {"kind": "pixels" | "none", "settings": {...}}
                        settings = the visual settings at that time (the
                        brightness).
     /lastImage.rgb     the drawing of the Pixels tab as it was shown
                        (pixel_image.ino, only written when it changed)

   New pixels or a brightness change only mark it; loop() writes once nothing
   changed for a few seconds (writing flash stalls the panels, so never while
   someone draws).

   At startup the boot animation runs as always (the name, the IP), then the
   outro starts by itself after STARTUP_HOLD_MS (or earlier, when the page is
   opened), and after the outro the drawing is shown.
   The Pixels tab before that wins: nothing is restored then.
------------------------------------------------------------------------- */

#include <LittleFS.h>
#include "settings.h"

static const char* LAST_CONTENT_FILE = "/lastContent.json";
static const char* LAST_IMAGE_FILE = "/lastImage.rgb";
static const unsigned long LAST_CONTENT_QUIET_MS = 5000;   // nothing changed this long: write
static const unsigned long STARTUP_HOLD_MS = 4000;         // the boot name stays this long after setup()
static const unsigned long STARTUP_GIVE_UP_MS = 20000;     // the outro takes far less

enum LastKind { LAST_NONE, LAST_PIXELS };

static bool lastContentDirty = false;
static bool lastContentSaveFailed = false;   // loop() does not try again by itself until the next change
static unsigned long lastContentChangedAtMs = 0;
static uint32_t savedImageVersion = 0xFFFFFFFF;   // the picture in /lastImage.rgb

static bool startupPending = false;   // shown after the boot animation
static LastKind startupKind = LAST_NONE;
static unsigned long startupSetupDoneAtMs = 0;

void noteLastContentChanged() {
  lastContentDirty = true;
  lastContentSaveFailed = false;
  lastContentChangedAtMs = millis();
}

static uint8_t currentKind() {   // a LastKind (not as the return type: the .ino prototypes come before the enum)
  if (pixelImageIsShown()) return LAST_PIXELS;
  return LAST_NONE;
}

void writeLastContentWhenQuiet() {
  if (!lastContentDirty || lastContentSaveFailed || millis() - lastContentChangedAtMs < LAST_CONTENT_QUIET_MS) return;
  if (startupPending) return;   // the restore did not happen yet: keep the old content
  lastContentSaveFailed = !writeLastContentNow();   // stays unsaved: Save settings tries again
}

// True: everything is on flash. False: the storage is full or not mounted.
bool writeLastContentNow() {
  if (!lastContentDirty) return true;
  if (startupPending) {   // the old content is not shown yet: keep it, only the brightness is new
    JsonDocument old;
    if (!readJsonFile(LAST_CONTENT_FILE, old)) return false;
    old.remove("settings");
    visualSettingsToJson(visualSettings, old["settings"].to<JsonObject>());
    return writeJsonFile(LAST_CONTENT_FILE, old);
  }

  bool ok = true;
  uint8_t kind = currentKind();
  if (kind == LAST_PIXELS && pixelImageVersion() != savedImageVersion) {
    if (savePixelImageFile(LAST_IMAGE_FILE)) savedImageVersion = pixelImageVersion();
    else ok = false;
  }
  JsonDocument doc;
  doc["drawing"] = currentDrawingIndex();   // the drawing open in the page: it plays its steps on startup
  if (playbackSettingsOn()) {   // Playback settings changed in the page since the drawing was saved
    JsonObject pb = doc["playback"].to<JsonObject>();
    pb["speed"] = playbackSettingsSpeed(); pb["realtime"] = playbackSettingsRealtime();
    pb["loop"] = playbackSettingsLoop(); pb["direction"] = playbackSettingsDirection();
  }
  doc["kind"] = kind == LAST_PIXELS ? "pixels" : "none";
  visualSettingsToJson(visualSettings, doc["settings"].to<JsonObject>());

  // the same as on flash: not written again
  String text;
  serializeJson(doc, text);
  File old = LittleFS.open(LAST_CONTENT_FILE, "r");
  bool same = old && old.size() == text.length() && old.readString() == text;
  if (old) old.close();
  if (!same) {
    File file = LittleFS.open(LAST_CONTENT_FILE, "w");
    if (!file) return false;
    if (file.print(text) != text.length()) ok = false;
    file.close();
  }
  if (ok) lastContentDirty = false;
  return ok;
}

// setup(): read what was shown last (the panels are up, WiFi not yet)
void loadLastContentAtStartup() {
  startupPending = false;
  JsonDocument doc;
  if (!readJsonFile(LAST_CONTENT_FILE, doc)) return;   // first start, or never shown anything
  String kind = doc["kind"] | "none";
  setCurrentDrawing(doc["drawing"] | -1);   // old files: none
  JsonObjectConst pbSaved = doc["playback"].as<JsonObjectConst>();   // old files: none (the drawing's own)
  if (!pbSaved.isNull() && currentDrawingIndex() >= 0)
    setPlaybackSettings(pbSaved["speed"] | 4, pbSaved["realtime"] | 1, pbSaved["loop"] | 0, pbSaved["direction"] | 0);
  JsonObjectConst saved = doc["settings"].as<JsonObjectConst>();
  // the settings (brightness) come back also when the setting is off
  if (!saved.isNull()) visualSettingsFromJson(saved, visualSettings);
  if (!panelSettings.showLastContent) return;   // nothing shows until the Pixels tab does
  if (kind == "pixels" && loadPixelImageFile(LAST_IMAGE_FILE)) {
    savedImageVersion = pixelImageVersion();
    startupKind = LAST_PIXELS;
  } else {
    return;
  }
  startupPending = true;
  startupSetupDoneAtMs = 0;
  lastContentDirty = false;
}

// loop(), every pass while something waits to be shown
void updateLastContentAtStartup() {
  if (!startupPending) return;
  // the Pixels tab came first: it wins
  if (pixelImageIsShown()) { startupPending = false; return; }
  if (!startupSetupDoneAtMs) startupSetupDoneAtMs = max(millis(), 1UL);   // the first pass = setup() is done
  if (bootScreenIsShown()) {
    // the boot name a little longer, then the outro (as when the page is opened)
    unsigned long since = millis() - startupSetupDoneAtMs;
    if (since >= STARTUP_HOLD_MS) askBootOutro();
    // the outro could not start (a boot font preview, a boot test ...): black, then the content
    if (since < STARTUP_HOLD_MS + STARTUP_GIVE_UP_MS) return;
    blankDisplay();
  }
  // the outro is over (black), or there was no boot screen
  startupPending = false;
  if (startupKind == LAST_PIXELS) {
    Serial.println("[OK] last content: the drawing");
    showPixelImage();
    startPixelPlayback(currentDrawingIndex());   // always: the drawing plays its saved steps (none: it just stays)
  }
  lastContentDirty = false;   // the same as on flash
}
