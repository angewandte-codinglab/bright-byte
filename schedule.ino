/* ----------------------------------------------------------------------
   SCHEDULE  -  turns the panel on and off at set times (like Noise_Fields)

   Up to 8 on/off periods, each with its own days. The panel is on while any
   period is active. The clock comes from the internet (NTP) over WiFi, so:
     - the schedule only works once the clock was set. Until then (also in
       the "bright-setup" network, which has no internet) the panel stays on.
     - once set, the clock keeps running on its own, also without WiFi.
       A later WiFi outage never switches the schedule off.

   While off: the panel is dark (the panel keeps refreshing a black picture,
   stopping Protomatter hangs on the ESP32-S3, see Noise_Fields) and the
   drawing pauses. An optional "still alive" pixel pulses in a corner: one 4 s
   pulse every 26 s. The page shows "in sleep mode!" in the Pixels heading.

   The CPU and WiFi keep full speed while off (until 2026-11-18 the CPU went
   down to 80 MHz and WiFi slept between pulses). The patched Protomatter
   times its short bitplanes with the CPU cycle counter, measured once at
   240 MHz when the panels start: at 80 MHz every plane ran 3x too long, the
   refresh dropped to a third and the panel flickered, only steady during the
   pulse (full speed). Sleeping WiFi disturbs the panel too (see setupWifi).

   The settings are saved by themselves in /schedule.json, a moment after
   the last change.
------------------------------------------------------------------------- */

#include <WiFi.h>
#include <LittleFS.h>
#include <esp_sntp.h>
#include <time.h>
#include "settings.h"

ScheduleSettings scheduleSettings;

static const char* SCHEDULE_FILE = "/schedule.json";
static const char* NTP_SERVER_1 = "pool.ntp.org";
static const char* NTP_SERVER_2 = "time.nist.gov";

// clock: set by the NTP callback (runs in the network task)
static volatile bool clockIsSet = false;
static volatile time_t lastClockSyncAt = 0;

// saving: written this long after the last change (writing flash pauses the panel)
static bool scheduleUnsaved = false;
static bool scheduleSaveFailed = false;   // loop() does not try again by itself until the next change
static unsigned long scheduleChangedAtMs = 0;
static const unsigned long SCHEDULE_SAVE_DELAY_MS = 2000;

// off period
static bool panelIsOff = false;
static bool pulsePixelIsLit = false;
static unsigned long lastPulseFrameAtMs = 0;

static const unsigned long OFF_IDLE_MS = 20;             // loop() pause while off
static const unsigned long PULSE_PERIOD_MS = 26000;      // one pulse every 26 s ...
static const unsigned long PULSE_LENGTH_MS = 4000;       // ... lasting 4 s
static const unsigned long PULSE_FRAME_MS = 40;

/* ---- saving ---------------------------------------------------------- */

static void scheduleToJson(JsonObject out) {
  out["enabled"] = scheduleSettings.enabled;
  JsonArray periods = out["periods"].to<JsonArray>();
  for (uint8_t i = 0; i < scheduleSettings.periodCount; i++) {
    const SchedulePeriod& period = scheduleSettings.periods[i];
    JsonObject item = periods.add<JsonObject>();
    char on[6], off[6];
    snprintf(on, sizeof(on), "%02u:%02u", period.onHour, period.onMinute);
    snprintf(off, sizeof(off), "%02u:%02u", period.offHour, period.offMinute);
    item["days"] = period.dayMask;
    item["on"] = on;
    item["off"] = off;
  }
  out["offPixel"] = scheduleSettings.offPixelEnabled;
  out["offPixelCorner"] = scheduleSettings.offPixelCorner;
  out["timezone"] = scheduleSettings.timezone;
}

// "HH:MM" -> hour and minute. False for anything else.
static bool readTime(const char* text, uint8_t& hour, uint8_t& minute) {
  int h, m;
  if (!text || sscanf(text, "%d:%d", &h, &m) != 2 || h < 0 || h > 23 || m < 0 || m > 59) return false;
  hour = h;
  minute = m;
  return true;
}

// Like the other settings: only the keys that are there change, the rest
// keeps its value (defaults when loading). A broken period list is ignored
// as a whole, so it can never wipe the periods.
static void scheduleFromJson(JsonObjectConst in, ScheduleSettings& s) {
  readNumber(in, "enabled", s.enabled, 0, 1);
  readNumber(in, "offPixel", s.offPixelEnabled, 0, 1);
  readNumber(in, "offPixelCorner", s.offPixelCorner, 0, 3);
  const char* timezone = in["timezone"] | (const char*)nullptr;
  if (timezone && timezone[0] && strlen(timezone) < sizeof(s.timezone)) strlcpy(s.timezone, timezone, sizeof(s.timezone));

  JsonArrayConst list = in["periods"].as<JsonArrayConst>();
  if (list.isNull() || list.size() == 0 || list.size() > MAX_SCHEDULE_PERIODS) return;
  SchedulePeriod periods[MAX_SCHEDULE_PERIODS];
  uint8_t count = 0;
  for (JsonObjectConst item : list) {
    SchedulePeriod& period = periods[count];
    long days = item["days"] | -1L;
    if (days < 0 || days > SCHEDULE_ALL_DAYS) return;
    period.dayMask = days;
    if (!readTime(item["on"] | "", period.onHour, period.onMinute)) return;
    if (!readTime(item["off"] | "", period.offHour, period.offMinute)) return;
    count++;
  }
  memcpy(s.periods, periods, sizeof(periods));
  s.periodCount = count;
}

void loadScheduleSettings() {
  scheduleSettings = ScheduleSettings();   // missing keys keep these defaults
  JsonDocument doc;
  if (readJsonFile(SCHEDULE_FILE, doc)) scheduleFromJson(doc.as<JsonObjectConst>(), scheduleSettings);
}

bool saveScheduleSettingsNow() {
  if (!scheduleUnsaved) return true;
  JsonDocument doc;
  scheduleToJson(doc.to<JsonObject>());
  if (!writeJsonFile(SCHEDULE_FILE, doc)) return false;   // stays unsaved: Save settings tries again
  scheduleUnsaved = false;
  scheduleSaveFailed = false;
  return true;
}

/* ---- clock ------------------------------------------------------------ */

static void clockWasSynced(struct timeval* now) {
  lastClockSyncAt = now->tv_sec;
  clockIsSet = true;   // stays true: a later WiFi outage does not stop the schedule
}

static void applyTimezone() {
  setenv("TZ", scheduleSettings.timezone, 1);
  tzset();
}

// Called after setupWifi(). Never waits: the clock is set in the background.
void setupClock() {
  applyTimezone();
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("[CLOCK] no internet WiFi: the schedule stays off until the clock is set");
    return;
  }
  startClockSync();
}

// Once, on the first connection (at boot or later via maintainWifi()).
void startClockSync() {
  static bool started = false;
  if (started) return;
  started = true;
  sntp_set_time_sync_notification_cb(clockWasSynced);
  configTzTime(scheduleSettings.timezone, NTP_SERVER_1, NTP_SERVER_2);   // syncs again every hour
}

// Seconds since the clock was last synced, -1 = never.
long clockSyncAgeSeconds() {
  if (!clockIsSet) return -1;
  return (long)(time(nullptr) - lastClockSyncAt);
}

/* ---- on or off? ------------------------------------------------------- */

static bool periodIsActive(const SchedulePeriod& period, const struct tm& now) {
  int nowMinutes = now.tm_hour * 60 + now.tm_min;
  int onMinutes = period.onHour * 60 + period.onMinute;
  int offMinutes = period.offHour * 60 + period.offMinute;
  bool today = (period.dayMask >> now.tm_wday) & 1;   // 0 = Sunday
  if (onMinutes == offMinutes) return today;           // same time: on all day
  if (onMinutes < offMinutes) return today && nowMinutes >= onMinutes && nowMinutes < offMinutes;
  // over midnight (e.g. 18:00 - 02:00): the morning part belongs to the day before
  bool yesterday = (period.dayMask >> ((now.tm_wday + 6) % 7)) & 1;
  return (today && nowMinutes >= onMinutes) || (yesterday && nowMinutes < offMinutes);
}

// True while the schedule wants the panel on. Always true while the schedule
// is switched off or the clock was never set.
bool scheduleSaysOn() {
  if (!scheduleSettings.enabled || !clockIsSet) return true;
  struct tm now;
  if (!getLocalTime(&now, 0)) return true;
  for (uint8_t i = 0; i < scheduleSettings.periodCount; i++) {
    if (periodIsActive(scheduleSettings.periods[i], now)) return true;
  }
  return false;
}

bool panelIsScheduledOff() { return panelIsOff; }

/* ---- the off period --------------------------------------------------- */

// One frame of the "still alive" pixel: dark -> full -> dark over the pulse,
// at most as bright as the panel brightness (hardware master) allows.
static void drawPulsePixel(unsigned long pulseMs) {
  float phase = (float)pulseMs / PULSE_LENGTH_MS;
  uint8_t level = (uint8_t)(255.0f * 0.5f * (1.0f - cosf(phase * 2.0f * PI)));
  DitherColor color = ditherColorFor(level, level, level, panelSettings.panelBrightness ? 10000 : 0);
  int x = (scheduleSettings.offPixelCorner & 1) ? MATRIX_WIDTH - 1 : 0;
  int y = (scheduleSettings.offPixelCorner & 2) ? displayPixelHeight() - 1 : 0;
  showSinglePixel(x, y, ditheredPixel(color, x, y));
}

static void updatePulsePixel(unsigned long now) {
  if (!scheduleSettings.offPixelEnabled) {
    if (pulsePixelIsLit) { blankDisplay(); pulsePixelIsLit = false; }
    return;
  }
  unsigned long position = now % PULSE_PERIOD_MS;
  if (position < PULSE_LENGTH_MS) {
    if (now - lastPulseFrameAtMs >= PULSE_FRAME_MS) {
      lastPulseFrameAtMs = now;
      drawPulsePixel(position);
      pulsePixelIsLit = true;
    }
  } else if (pulsePixelIsLit) {
    blankDisplay();
    pulsePixelIsLit = false;
  }
}

// Called from loop(). Returns true while the panel is off: then nothing
// else is drawn.
bool updateSchedule() {
  unsigned long now = millis();
  if (scheduleUnsaved && !scheduleSaveFailed && now - scheduleChangedAtMs >= SCHEDULE_SAVE_DELAY_MS) scheduleSaveFailed = !saveScheduleSettingsNow();

  bool shouldBeOff = !scheduleSaysOn();
  if (shouldBeOff && !panelIsOff) {
    panelIsOff = true;
    pulsePixelIsLit = false;
    Serial.println("[SCHEDULE] off");
    blankDisplay();
  } else if (!shouldBeOff && panelIsOff) {
    panelIsOff = false;
    Serial.println("[SCHEDULE] on");
    blankDisplay();
    redrawPixelImage();
  }
  if (!panelIsOff) return false;

  updatePulsePixel(now);
  pauseUnlocked(OFF_IDLE_MS);   // the web task works meanwhile
  return true;
}

/* ---- web interface ---------------------------------------------------- */

void scheduleStatusToJson(JsonObject out) {
  scheduleToJson(out);
  out["clockSet"] = (bool)clockIsSet;
  out["clockSyncAge"] = clockSyncAgeSeconds();
  out["isOff"] = panelIsOff;
  out["hasInternetWifi"] = WiFi.getMode() == WIFI_STA;
  struct tm now;
  if (clockIsSet && getLocalTime(&now, 0)) {
    char text[24];
    strftime(text, sizeof(text), "%a %H:%M", &now);
    out["deviceTime"] = text;
  }
}

void changeSchedule(JsonObjectConst in) {
  char timezoneBefore[sizeof(scheduleSettings.timezone)];
  strlcpy(timezoneBefore, scheduleSettings.timezone, sizeof(timezoneBefore));
  scheduleFromJson(in, scheduleSettings);
  if (strcmp(timezoneBefore, scheduleSettings.timezone) != 0) applyTimezone();   // works offline too
  scheduleUnsaved = true;
  scheduleSaveFailed = false;
  scheduleChangedAtMs = millis();
}
