/* ----------------------------------------------------------------------
   WiFi + name on the network

   Tries the networks saved on the board (page or USB, newest first), then those from secrets.h, one after the other. Once connected the
   device answers to http://<name>.local (matrix + board id, e.g. matrix3479.local)

   Hotspot (can be switched off in the settings): if no known network can be reached (at boot for BOOT_WIFI_WAIT_MS, or when the
   connected network drops out for longer than HOTSPOT_AFTER_MS) the device
   opens its own WPA2 network named by the board id, e.g. "3479" (password matrix
   + the id, "matrix3479", or HOTSPOT_NAME / HOTSPOT_PASSWORD from secrets.h).
   Join it and open http://<name>.local or http://192.168.4.1
   Meanwhile it keeps looking for the known networks every
   RETRY_INTERVAL_MS and closes the hotspot as soon as one is back. Looking
   means switching radio channels, which would throw phones off the
   hotspot, so it only looks while nobody is connected to the hotspot.
------------------------------------------------------------------------- */

#include <WiFi.h>
#include <ESPmDNS.h>
#include <DNSServer.h>
#include "settings.h"
#include "secrets.h"

// secrets.h may set its own; WPA2 needs 8 to 63 characters. Without them the
// hotspot is called by the board id (matrix3479 -> "3479") with defaultPassword() (matrix3479).
#ifdef HOTSPOT_PASSWORD
static String hotspotPassword() { return HOTSPOT_PASSWORD; }
#else
static String hotspotPassword() { return defaultPassword(); }
#endif
#ifdef HOTSPOT_NAME
static String hotspotName() { return HOTSPOT_NAME; }
#else
static String hotspotName() { return boardId(); }
#endif

const char* DEVICE_HOSTNAME = deviceSettings.hostname;   // -> <name>.local, set in the page

const unsigned long HOTSPOT_AFTER_MS = 30000;     // lost network: time the WiFi gets to reconnect by itself
// At boot: keeps scanning and trying the known networks this long before it
// opens the hotspot. Ten boards switched on together can keep a router busy
// (or the router itself is still starting), so one failed attempt is not enough.
const unsigned long BOOT_WIFI_WAIT_MS = 30000;
const unsigned long RETRY_INTERVAL_MS = 30000;    // hotspot on: look for known networks this often
const unsigned long CONNECT_TIMEOUT_MS = 15000;   // one attempt to join a known network

// each entry is { name, password }, see secrets.h
const char* secretsNetworks[][2] = { WIFI_NETWORKS_LIST };
const int secretsNetworkCount = sizeof(secretsNetworks) / sizeof(secretsNetworks[0]);

// The known networks: those saved on the board first (newest first), then those of secrets.h.
static int knownNetworkCount() { return deviceSettings.wifiCount + secretsNetworkCount; }
static const char* knownName(int i) {
  return i < deviceSettings.wifiCount ? deviceSettings.wifi[i].ssid : secretsNetworks[i - deviceSettings.wifiCount][0];
}
static const char* knownPassword(int i) {
  return i < deviceSettings.wifiCount ? deviceSettings.wifi[i].password : secretsNetworks[i - deviceSettings.wifiCount][1];
}

bool isKnownWifi(const char* ssid) {
  for (int i = 0; i < knownNetworkCount(); i++) {
    if (strcmp(knownName(i), ssid) == 0) return true;
  }
  return false;
}

bool isPrivateWifi(const String& ssid) {
  for (int i = 0; i < deviceSettings.wifiCount; i++) {
    if (ssid == deviceSettings.wifi[i].ssid) return false;   // added on the page or over USB
  }
  for (int i = 0; i < secretsNetworkCount; i++) {
    if (ssid == secretsNetworks[i][0]) return true;
  }
  return false;
}

// Names only, never a password: the saved ones, and with withPrivate (USB) those
// of secrets.h that are not among them.
void knownWifiToJson(JsonArray out, bool withPrivate) {
  int count = withPrivate ? knownNetworkCount() : deviceSettings.wifiCount;
  for (int i = 0; i < count; i++) {
    const char* ssid = knownName(i);
    bool listed = !ssid[0];
    for (JsonObject network : out) listed = listed || strcmp(network["ssid"], ssid) == 0;
    if (listed) continue;
    JsonObject network = out.add<JsonObject>();
    network["ssid"] = ssid;
    network["saved"] = i < deviceSettings.wifiCount;
    network["show"] = wifiShownAtStart(ssid);
  }
}

static DNSServer hotspotDns;   // answers <name>.local for phones without mDNS (Android)
static bool hotspotOn = false;

void reannounceOta();   // ota.ino

static bool isConnected() { return WiFi.status() == WL_CONNECTED; }

// The mDNS responder doesn't reliably answer after the network changed on
// this core, so it is restarted after every change.
static void startMdns() {
  MDNS.end();
  if (MDNS.begin(DEVICE_HOSTNAME)) {
    MDNS.addService("http", "tcp", 80);
    reannounceOta();
    Serial.printf("[OK] mDNS: http://%s.local\n", DEVICE_HOSTNAME);
  } else {
    Serial.println("[WARN] mDNS failed to start");
  }
}

// The first known network the last scan found, looking from number `first` on
// (and around), or -1. So a network that could not be joined (wrong password)
// does not keep the ones after it from being tried.
static int knownNetworkInScan(int foundCount, int first) {
  int knownCount = knownNetworkCount();
  for (int k = 0; k < knownCount; k++) {
    int i = (first + k) % knownCount;
    for (int j = 0; j < foundCount; j++) {
      if (WiFi.SSID(j) == knownName(i)) return i;
    }
  }
  return -1;
}

// What the start screen says once the board knows where it is: the IP and the
// name of the network, unless that one is set not to be shown.
void bootStatusLines(String& line1, String& line2) {
  if (WiFi.status() != WL_CONNECTED) {
    line1 = "hotspot " + hotspotName();
    line2 = WiFi.softAPIP().toString();
  } else if (wifiShownAtStart(WiFi.SSID().c_str())) {
    line1 = WiFi.localIP().toString();
    line2 = WiFi.SSID();
  } else {
    line1 = "wifi";
    line2 = "connected";
  }
}

// Boot screen while the board looks for a network: "looking for" over
// "wifi" with dots that count up (wifi, wifi., wifi.., wifi...). Call it
// often; it redraws only every 350 ms.
void showWifiSearch() {
  static unsigned long lastAt = 0;
  static int dots = 3;
  if (lastAt && millis() - lastAt < 350) { updateBootStar(); return; }   // the star moves meanwhile
  lastAt = millis();
  dots = (dots + 1) % 4;
  char line[8] = "wifi";
  for (int i = 0; i < dots; i++) strcat(line, ".");
  showBootMessage("looking for", line);
}

static bool connectTo(const char* name, const char* password) {
  Serial.printf("[WiFi] trying '%s' ...\n", name);
  WiFi.begin(name, password);
  unsigned long startedAt = millis();
  while (!isConnected() && millis() - startedAt < CONNECT_TIMEOUT_MS) { showWifiSearch(); delay(50); }
  if (isConnected()) return true;
  WiFi.disconnect();   // a clean start for the next attempt
  return false;
}

// Waits with the dots moving (no WiFi traffic meanwhile).
static void waitShowingSearch(unsigned long ms) {
  for (unsigned long startedAt = millis(); millis() - startedAt < ms; ) { showWifiSearch(); delay(50); }
}

// One scan, then every known network in range is tried, in the order of the list.
static bool scanAndConnect() {
  WiFi.scanNetworks(true);   // in the background, so the dots on the panels keep moving
  int foundCount;
  while ((foundCount = WiFi.scanComplete()) == WIFI_SCAN_RUNNING) { showWifiSearch(); delay(50); }
  if (foundCount < 0) foundCount = 0;
  int knownCount = knownNetworkCount();
  bool inRange[knownCount];
  for (int i = 0; i < knownCount; i++) {
    inRange[i] = false;
    for (int j = 0; j < foundCount; j++) {
      if (WiFi.SSID(j) == knownName(i)) inRange[i] = true;
    }
  }
  WiFi.scanDelete();
  for (int i = 0; i < knownNetworkCount(); i++) {
    if (inRange[i] && connectTo(knownName(i), knownPassword(i))) return true;
  }
  return false;
}

static void startHotspot() {
  WiFi.setAutoReconnect(false);   // its retries switch channels all the time; maintainWifi() retries instead
  WiFi.disconnect();
  WiFi.mode(WIFI_AP_STA);         // station stays on to look for the known networks
  WiFi.softAP(hotspotName().c_str(), hotspotPassword().c_str());
  hotspotDns.start(53, String(DEVICE_HOSTNAME) + ".local", WiFi.softAPIP());   // the page name, not the WiFi name
  hotspotOn = true;
  Serial.printf("[WARN] No known WiFi. Hotspot '%s' (WPA2) on, http://%s.local or http://%s\n",
                hotspotName().c_str(), DEVICE_HOSTNAME, WiFi.softAPIP().toString().c_str());
  startMdns();
}

static void stopHotspot() {
  hotspotDns.stop();
  WiFi.softAPdisconnect(true);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  hotspotOn = false;
  Serial.println("[OK] Hotspot off");
}

bool wifiHotspotIsOn() { return hotspotOn; }

void setupWifi() {
  WiFi.persistent(false);   // don't rewrite the flash on every attempt
  WiFi.mode(WIFI_STA);
  WiFi.setHostname(DEVICE_HOSTNAME);
  WiFi.setSleep(false);   // keeps <name>.local reliably reachable

  // A random pause first, so boards switched on together don't all ask the
  // router in the same moment. Then scan and try the known networks in range
  // again and again (with a random pause in between) for BOOT_WIFI_WAIT_MS.
  unsigned long bootWifiStartedAt = millis();
  waitShowingSearch(esp_random() % 3000);
  bool connected = false;
  for (int attempt = 1; ; attempt++) {
    connected = scanAndConnect();
    if (connected || millis() - bootWifiStartedAt >= BOOT_WIFI_WAIT_MS) break;
    Serial.printf("[WiFi] attempt %d: no known network joined, trying again\n", attempt);
    waitShowingSearch(2000 + esp_random() % 4000);
  }

  if (connected) {
    Serial.printf("[OK] WiFi connected to '%s', IP %s\n", WiFi.SSID().c_str(), WiFi.localIP().toString().c_str());
    String line1, line2;
    bootStatusLines(line1, line2);   // the IP and the WiFi name under it, unless that one is set not to be shown
    showBootMessage(line1.c_str(), line2.c_str());
    startMdns();
  } else if (deviceSettings.hotspotEnabled) {
    startHotspot();
    String title = "hotspot " + hotspotName();   // the WiFi name to join, the address under it
    showBootMessage(title.c_str(), WiFi.softAPIP().toString().c_str());
  } else {
    Serial.println("[WARN] No known WiFi, and the own network is switched off in the settings");
    showBootMessage("no wifi", "hotspot off");
  }
  // leave the message on the panels for a moment (the star under it keeps twinkling)
  for (unsigned long shownAt = millis(); millis() - shownAt < 2500; ) { updateBootStar(); delay(20); }
}

/* Called from loop(): opens the hotspot when the network is gone, looks for
   the known networks while the hotspot is on, closes it when one is back. */
void maintainWifi() {
  static bool wasConnected = isConnected();
  static unsigned long lostAt = 0;
  static unsigned long lastRetry = 0;
  static bool scanning = false;
  static bool joining = false;
  static unsigned long joinStartedAt = 0;
  static int nextToTry = 0;   // so one that fails does not hide the ones after it

  unsigned long now = millis();
  bool connected = isConnected();

  if (hotspotOn) hotspotDns.processNextRequest();

  if (connected) {
    if (!wasConnected) {
      wasConnected = true;
      joining = false;
      Serial.printf("[OK] WiFi connected to '%s', IP %s\n", WiFi.SSID().c_str(), WiFi.localIP().toString().c_str());
      if (hotspotOn) stopHotspot();
      startMdns();
      startClockSync();   // schedule.ino, in case the board started without internet
    }
    return;
  }

  if (wasConnected) {
    wasConnected = false;
    lostAt = now;
    Serial.println("[WARN] WiFi connection lost");
  }

  if (!hotspotOn) {
    if (deviceSettings.hotspotEnabled) {
      // let the WiFi reconnect by itself first (a router restart, a short dropout)
      if (now - lostAt >= HOTSPOT_AFTER_MS) {
        startHotspot();
        lastRetry = now;
      }
      return;
    }
    // Own network switched off: nothing else can bring the board back, so it keeps looking for
    // the known networks itself (the scan / join below), also when it never found one at boot.
  }

  // a join attempt that didn't work: stop it, so the radio stays on the hotspot's channel
  if (joining) {
    if (now - joinStartedAt < CONNECT_TIMEOUT_MS) return;
    joining = false;
    WiFi.disconnect();
    Serial.println(hotspotOn ? "[WiFi] no luck, hotspot stays on" : "[WiFi] no luck, looking again later");
  }

  if (scanning) {
    int foundCount = WiFi.scanComplete();
    if (foundCount == WIFI_SCAN_RUNNING) return;
    scanning = false;
    int i = knownNetworkInScan(foundCount, nextToTry);
    WiFi.scanDelete();
    if (i >= 0) {
      nextToTry = i + 1;
      Serial.printf("[WiFi] '%s' is back, trying it ...\n", knownName(i));
      WiFi.begin(knownName(i), knownPassword(i));
      joining = true;
      joinStartedAt = now;
    }
    return;
  }

  if (now - lastRetry < RETRY_INTERVAL_MS) return;
  lastRetry = now;
  if (WiFi.softAPgetStationNum() > 0) return;   // someone is using the hotspot: don't disturb
  WiFi.scanNetworks(true);   // in the background, the result is picked up above
  scanning = true;
}
