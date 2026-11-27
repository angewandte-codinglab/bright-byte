/* ----------------------------------------------------------------------
   OTA - update the firmware over WiFi

   PlatformIO:  pio run -e matrixportal_esp32s3_ota -t upload
   Arduino IDE: Tools > Port > "<name> at <ip>" (network port)

   Set OTA_ENABLED to 0 to leave OTA out of the build completely.
------------------------------------------------------------------------- */

#define OTA_ENABLED 1

#include "settings.h"

#if OTA_ENABLED
#include <ArduinoOTA.h>
#include <ESPmDNS.h>

extern const char* DEVICE_HOSTNAME;
static bool otaHoldsLock = false;

void setupOta() {
  ArduinoOTA.setHostname(DEVICE_HOSTNAME);
  if (loginActive()) ArduinoOTA.setPassword(loginPassword().c_str());   // the same as the page
  // The update holds the lock until the restart: loop() stops (the last picture stays),
  // nothing else writes files meanwhile and the update has the board for itself.
  ArduinoOTA.onStart([]() {
    Serial.println("[OTA] update starting");
    if (!otaHoldsLock) { stateLockTake(); otaHoldsLock = true; }
  });
  ArduinoOTA.onEnd([]() { Serial.println("\n[OTA] done, rebooting"); });
  ArduinoOTA.onProgress([](unsigned int done, unsigned int total) {
    Serial.printf("[OTA] %u%%\r", (done * 100) / total);
  });
  ArduinoOTA.onError([](ota_error_t error) {
    Serial.printf("[OTA] error %u\n", error);
    if (otaHoldsLock) { otaHoldsLock = false; stateLockGive(); }   // the show goes on
  });
  ArduinoOTA.begin();
  Serial.println("[OK] OTA ready");
}

void handleOta() { ArduinoOTA.handle(); }

// mDNS restarts (wifi_setup.ino) drop the "arduino" service ArduinoOTA.begin() added
void reannounceOta() { MDNS.enableArduino(3232, false); }

#else
void setupOta() {}
void handleOta() {}
void reannounceOta() {}
#endif
