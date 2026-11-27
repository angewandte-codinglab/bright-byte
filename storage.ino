/* ----------------------------------------------------------------------
   Storage (LittleFS, the small file system inside the ESP32's flash)

     /panel.json        hardware settings (panel count, layout, ...)
     /lastContent.json  what the panels showed last (last_content.ino)
     /drawings/0.json   drawings of the pixel editor, one per file (pixel_image.ino)
     /schedule.json     the on/off schedule (schedule.ino)

   Everything is JSON, see settings_json.ino for how old files are handled.
------------------------------------------------------------------------- */

#include <LittleFS.h>
#include "settings.h"

VisualSettings visualSettings;
PanelSettings panelSettings;

static const char* PANEL_FILE = "/panel.json";

void setupStorage() {
  if (!LittleFS.begin(true)) {   // true = format on first use
    Serial.println("[FAIL] LittleFS could not start - nothing will be saved");
  }
  loadDrawingNames();
}

bool readJsonFile(const char* path, JsonDocument& doc) {
  File file = LittleFS.open(path, "r");
  if (!file) return false;
  DeserializationError error = deserializeJson(doc, file);
  file.close();
  return !error;
}

bool writeJsonFile(const char* path, const JsonDocument& doc) {
  File file = LittleFS.open(path, "w");
  if (!file) return false;
  serializeJson(doc, file);
  file.close();
  return true;
}

/* ---- panel (hardware) settings ---- */

void savePanelSettings() {
  JsonDocument doc;
  panelSettingsToJson(panelSettings, doc.to<JsonObject>());
  writeJsonFile(PANEL_FILE, doc);
}

void loadPanelSettings() {
  JsonDocument doc;
  panelSettings = PanelSettings();   // start from defaults, so missing keys get defaults
  if (!readJsonFile(PANEL_FILE, doc)) return;
  panelSettingsFromJson(doc.as<JsonObjectConst>(), panelSettings);
  // Once, for files saved before blackFloor existed (Nov 2026): the defaults
  // for dithering + gamma (now off + CIE 1931) replace the old values. Saved
  // again right away, so a later choice stays.
  if (doc["blackFloor"].isNull()) {
    panelSettings.ditherEnabled = PanelSettings().ditherEnabled;
    panelSettings.gammaMode = GAMMA_CIE1931;
    savePanelSettings();
  }
}
