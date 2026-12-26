/* ----------------------------------------------------------------------
   BRIGHT-BYTE  -  a pixel editor for stacked HUB75 panels

   Files of this program:
     pixel_image.ino    the picture of the pixel editor (Pixels tab), saved drawings  <- start reading here
     pixel_stream.cpp   the live stream of the pixel editor (WebSocket, port 81)
     pixel_playback.ino the board plays the steps of a drawing by itself
     settings.h         all settings with defaults and limits
     hub75.ino          panel setup and drawing helpers
     dither.ino         brightness as real LED power, dithered
     web_server.ino     the web interface backend, web_page.h is the page
     storage.ino        panel settings and the file helpers (LittleFS)
     settings_json.ino  settings <-> JSON
     wifi_setup.ino     WiFi and http://<name>.local (name: device_settings.ino)
     usb_console.ino    settings over the USB cable (tools/usb_settings.html)
     schedule.ino       turns the panel on and off at set times
     motion.ino         the board's accelerometer: the motion pen of the Pixels tab
     last_content.ino   shows the last drawing again after a reboot
     ota.ino            update over WiFi

   TWO CORES, TWO TASKS
     core 1  loop(): the show. The picture to the panels
             (their refresh interrupt runs on this core too), flash writes.
     core 0  webTask(): the web page, WiFi upkeep, OTA. The WiFi itself lives
             on this core as well.
   A browser loading the page or a slow answer over WiFi so never holds up a
   frame.

   Both tasks use the same settings, picture and flash, so they take turns
   with ONE lock (stateLock): loop() holds it for one pass, a web request
   holds it only while its handler works on the settings - not while the
   request comes in or the answer goes out (see route() in web_server.ino).
   New code that runs outside loop() and touches settings, the picture, the
   panels or files needs a  StateLock lock;  first.
------------------------------------------------------------------------- */

#include "settings.h"

// loop() runs the dither and the panel output: more than the default 8 KB of stack.
SET_LOOP_TASK_STACK_SIZE(32 * 1024);

/* ---- the lock both tasks take turns with ---- */
static SemaphoreHandle_t stateLock = nullptr;
static uint32_t longestLockWaitMs = 0;
// Tasks waiting for the lock. A FreeRTOS mutex is not handed over to a waiting
// task: loop() would take it straight back. So loop() first lets the waiters go.
static volatile int lockWaiters = 0;

// The same task may take it again while it has it (a handler that calls a function which locks too).
void stateLockTake() {
  if (!stateLock) return;   // before setup() made it: only one task runs
  uint32_t askedAt = millis();
  __atomic_add_fetch(&lockWaiters, 1, __ATOMIC_SEQ_CST);
  xSemaphoreTakeRecursive(stateLock, portMAX_DELAY);
  __atomic_sub_fetch(&lockWaiters, 1, __ATOMIC_SEQ_CST);
  uint32_t waited = millis() - askedAt;
  if (waited > longestLockWaitMs) longestLockWaitMs = waited;
}

void stateLockGive() {
  if (stateLock) xSemaphoreGiveRecursive(stateLock);
}

// loop() only (it holds the lock once): pause without the lock, so the web task is not kept waiting
void pauseUnlocked(uint32_t ms) {
  stateLockGive();
  delay(ms);
  stateLockTake();
}

// the longest any task waited for the other since the last call
uint32_t takeLongestLockWaitMs() {
  uint32_t longest = longestLockWaitMs;
  longestLockWaitMs = 0;
  return longest;
}

/* ---- core 0: web page, WiFi upkeep, OTA ---- */
static TaskHandle_t webTaskHandle = nullptr;

static void webTask(void*) {
  for (;;) {
    handleOta();
    maintainWifi();          // hotspot when no known network is there
    handleWebServer();       // takes the lock itself, per request
    handleUsbConsole();      // settings over the USB cable (usb_console.ino)
    delay(1);                // nothing to do most of the time: the core is free for the WiFi
  }
}

void setup() {
  // USB serial must never hold up the loop: with the board on USB but no monitor reading,
  // every print waited 20 x 100 ms (MultiPanel: the animation stopped for 2 s every few seconds).
  // Timeout 0 = a line that does not fit is dropped; the bigger buffer keeps bursts for a monitor.
  Serial.setTxBufferSize(4096);
  Serial.setRxBufferSize(1024);   // a command line of usb_console.ino
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0);
  delay(200);
  Serial.println("\n=== BRIGHT-BYTE ===");
  stateLock = xSemaphoreCreateRecursiveMutex();

  setupStorage();
  loadPanelSettings();      // panel count etc. must be known before the panels start
  loadDeviceSettings();     // name, hotspot, password
  loadScheduleSettings();
  setupHub75();
  showWifiSearch();   // "looking for wifi", the board's name (matrix / 1234) from the first moment
  loadLastContentAtStartup();   // the drawing shown last (last_content.ino)

  setupWifi();
  setupClock();             // the schedule's clock, set over the internet in the background
  setupOta();
  setupWebServer();
  // The web task starts last: until here setup() was alone with the settings.
  // Half the stack of loop(): no handler needs more.
  if (xTaskCreatePinnedToCore(webTask, "web", 16 * 1024, nullptr, 1, &webTaskHandle, 0) != pdPASS) {
    Serial.println("[FAIL] web task could not start");
  }
  Serial.println("[OK] ready");
}

/* Every 10 s on the serial monitor: how long a picture takes to present (dither +
   panel buffer + show(), which may wait for the panel refresh to swap buffers),
   the longest lock wait, free internal RAM and how much of the web and stream
   tasks' stack was never used. */
static void reportCoreTimes() {
  static unsigned long lastAt = 0;
  unsigned long now = millis();
  if (now - lastAt < 10000) return;
  lastAt = now;
  uint32_t pixelPresents;
  float pixelMs, pixelShowMs, pixelMaxMs;
  takePixelPresentTimes(pixelPresents, pixelMs, pixelShowMs, pixelMaxMs);
  Serial.printf("[CORES] lock wait max %u ms  internal free %u (largest %u)  web stack left %u  stream stack left %u  pixels: %u presents, %.2f ms each (show() %.2f), max %.2f\n",
                (unsigned)takeLongestLockWaitMs(),
                (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT),
                (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT),
                webTaskHandle ? (unsigned)uxTaskGetStackHighWaterMark(webTaskHandle) : 0u,
                (unsigned)pixelStreamStackLeft(), (unsigned)pixelPresents, pixelMs, pixelShowMs, pixelMaxMs);
}

void loop() {
  // a web request (or OTA) waits for the lock: it goes first, about 1 ms
  while (lockWaiters > 0) delay(1);
  StateLock lock;          // until the end of this pass (web_server.ino waits for it per request)

  writeLastContentWhenQuiet();
  updateMasterBrightness();   // panel brightness = hardware dimming (hub75.ino)
  reportCoreTimes();       // [CORES] line on the serial monitor every 10 s

  if (restartIsDue()) ESP.restart();

  // the schedule's off period: dark panel (maybe a pulsing pixel), nothing else drawn
  if (updateSchedule()) return;

  // Settings > Boot font was changed: its preview stays a few seconds
  if (updateBootPreview()) { pauseUnlocked(1); return; }   // short: the boot frames come at 60 a second

  updateMotion();        // the motion sensor, 100 times a second while it is on (motion.ino)
  updateButtons();       // UP / DOWN buttons (motion.ino)
  updateDitherFrame();   // a moving dither pattern; the picture is presented again when it changed

  updateLastContentAtStartup();   // after a reboot: the boot animation, then the last code / drawing

  // the pixel editor's picture, otherwise the panel stays dark
  // (or the boot name stays, with the star on the lower panel when there are two)
  // (the first page load after a boot ends the boot screen with the outro)
  if (pixelImageIsShown()) { endBootScreen(); updatePixelImage(); }
  else if (!updateBootOutro() && !updateWaitingScreen()) updateBootStar();   // after the outro: "waiting for pixels"
}
