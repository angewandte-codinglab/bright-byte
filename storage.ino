/* ----------------------------------------------------------------------
   Storage (LittleFS, the small file system inside the ESP32's flash)

     /panel.json        hardware settings (panel count, layout, ...)
     /lastContent.json  what the panels showed last (last_content.ino)
     /drawings/0.json   drawings of the pixel editor, one per file (pixel_image.ino)
     /schedule.json     the on/off schedule (schedule.ino)

   Everything is JSON, see settings_json.ino for how old files are handled.
------------------------------------------------------------------------- */

#include <LittleFS.h>
#include <esp_partition.h>
#include "settings.h"

VisualSettings visualSettings;
PanelSettings panelSettings;

static const char* PANEL_FILE = "/panel.json";

// True when the storage partition ("spiffs" in partitions.csv) has never been
// written: every byte 0xFF, as on a new or fully erased board.
static bool storageIsBlank() {
  const esp_partition_t* part = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_SPIFFS, "spiffs");
  if (!part) return false;
  uint8_t block[256];
  for (size_t offset = 0; offset < part->size; offset += sizeof(block)) {
    if (esp_partition_read(part, offset, block, sizeof(block)) != ESP_OK) return false;
    for (uint8_t b : block) if (b != 0xFF) return false;
  }
  return true;
}

// The storage holds the drawings and /device.json (the board's id and boot
// color). It is only ever formatted when it is blank: if it holds data that
// does not mount (another firmware's file system, a damaged block), it is left
// as it is, so a backup can still be read out over USB (flasher/ page).
void setupStorage() {
  if (!LittleFS.begin(false)) {
    if (storageIsBlank()) {
      Serial.println("[OK] storage is new, formatting it");
      if (!LittleFS.begin(true)) Serial.println("[FAIL] LittleFS could not start - nothing will be saved");
    } else {
      Serial.println("[FAIL] storage holds data that does not mount - NOT formatted, kept as it is; nothing will be saved");
    }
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
  size_t expected = measureJson(doc);
  bool ok = serializeJson(doc, file) == expected;   // less: the storage is full
  file.close();
  if (!ok) Serial.printf("[FAIL] could not write %s\n", path);
  return ok;
}

/* ---- panel (hardware) settings ---- */

bool savePanelSettings() {
  JsonDocument doc;
  panelSettingsToJson(panelSettings, doc.to<JsonObject>());
  return writeJsonFile(PANEL_FILE, doc);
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
