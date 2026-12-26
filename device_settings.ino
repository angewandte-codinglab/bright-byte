/* ----------------------------------------------------------------------
   Device settings: name on the network, own WiFi network on/off, user + password, saved WiFi networks

   Kept in /device.json. A missing file or key gives the defaults of
   DeviceSettings (name "matrix", own network on, no password), so devices
   from before this file existed behave as they did.
------------------------------------------------------------------------- */

#include "settings.h"
#include "pixel_fonts.h"   // pixelFontIndex(): drop a stored boot font that no longer exists

DeviceSettings deviceSettings;

static const char* DEVICE_FILE = "/device.json";

// "My Board 2" -> "my-board-2": letters, digits and hyphens, as a network name needs
void makeHostname(const char* name, char* hostname, size_t size) {
  size_t length = 0;
  bool pendingDash = false;
  for (const char* c = name; *c && length < size - 1; c++) {
    char letter = tolower((unsigned char)*c);
    if ((letter >= 'a' && letter <= 'z') || (letter >= '0' && letter <= '9')) {
      if (pendingDash && length > 0 && length < size - 2) hostname[length++] = '-';
      pendingDash = false;
      hostname[length++] = letter;
    } else {
      pendingDash = true;
    }
  }
  hostname[length] = 0;
  if (length == 0) strlcpy(hostname, "matrix", size);
}

// own user + password set in Settings
bool deviceHasPassword() {
  return deviceSettings.user[0] && deviceSettings.password[0];
}

// the 4-digit id of the board: the digits at the end of its network name
// (matrix3479 -> 3479); a name without digits at the end: the whole name
String boardId() {
  const char* name = deviceSettings.hostname;
  const char* digits = name + strlen(name);
  while (digits > name && isdigit((unsigned char)digits[-1])) digits--;
  return *digits ? String(digits) : String(name);
}

// the board's own WiFi and the default page login: matrix + the id (matrix3479)
String defaultPassword() { return String(DEFAULT_PASSWORD_PREFIX) + boardId(); }

// The login of the page, the API and OTA: the own user + password, else with
// Settings > Web page login the board id + defaultPassword(), else none.
bool loginActive() { return deviceHasPassword() || deviceSettings.webLogin; }
// The page and the API ask for the login only on the board's own WiFi (hotspot).
// On a known WiFi (the one from Settings or secrets.h) they never do.
bool loginRequired() { return loginActive() && wifiHotspotIsOn(); }
String loginUser() { return deviceHasPassword() ? String(deviceSettings.user) : boardId(); }
String loginPassword() { return deviceHasPassword() ? String(deviceSettings.password) : defaultPassword(); }

void saveDeviceSettings() {
  JsonDocument doc;
  doc["name"] = deviceSettings.name;
  doc["hotspotEnabled"] = deviceSettings.hotspotEnabled;
  doc["user"] = deviceSettings.user;
  doc["password"] = deviceSettings.password;
  JsonArray wifi = doc["wifi"].to<JsonArray>();
  for (int i = 0; i < deviceSettings.wifiCount; i++) {
    JsonObject network = wifi.add<JsonObject>();
    network["ssid"] = deviceSettings.wifi[i].ssid;
    network["password"] = deviceSettings.wifi[i].password;
  }
  JsonArray hidden = doc["hideAtStart"].to<JsonArray>();
  for (int i = 0; i < deviceSettings.hiddenWifiCount; i++) hidden.add((const char*)deviceSettings.hiddenWifi[i]);
  doc["uiBrightness"] = deviceSettings.uiBrightness;
  doc["uiContrast"] = deviceSettings.uiContrast;
  doc["uiSaturation"] = deviceSettings.uiSaturation;
  doc["bootFont"] = deviceSettings.bootFont;
  doc["bootColor"] = deviceSettings.bootColor;
  doc["webLogin"] = deviceSettings.webLogin;
  writeJsonFile(DEVICE_FILE, doc);
}

static void appendSavedWifi(const char* ssid, const char* password) {
  if (!ssid[0] || deviceSettings.wifiCount >= SAVED_WIFI_MAX) return;
  SavedWifi& network = deviceSettings.wifi[deviceSettings.wifiCount++];
  strlcpy(network.ssid, ssid, sizeof(network.ssid));
  strlcpy(network.password, password, sizeof(network.password));
}

// Files from before the list have one network in "wifiSsid" / "wifiPassword".
static void loadSavedWifi(JsonObjectConst doc) {
  if (!doc["wifi"].is<JsonArrayConst>()) {
    appendSavedWifi(doc["wifiSsid"] | "", doc["wifiPassword"] | "");
    return;
  }
  for (JsonObjectConst network : doc["wifi"].as<JsonArrayConst>()) appendSavedWifi(network["ssid"] | "", network["password"] | "");
}

static int savedWifiIndex(const char* ssid) {
  for (int i = 0; i < deviceSettings.wifiCount; i++) {
    if (strcmp(deviceSettings.wifi[i].ssid, ssid) == 0) return i;
  }
  return -1;
}

static void removeSavedWifi(int index) {
  for (int i = index; i + 1 < deviceSettings.wifiCount; i++) deviceSettings.wifi[i] = deviceSettings.wifi[i + 1];
  deviceSettings.wifi[--deviceSettings.wifiCount] = SavedWifi{};
}

static int hiddenWifiIndex(const char* ssid) {
  for (int i = 0; i < deviceSettings.hiddenWifiCount; i++) {
    if (strcmp(deviceSettings.hiddenWifi[i], ssid) == 0) return i;
  }
  return -1;
}

bool wifiShownAtStart(const char* ssid) { return hiddenWifiIndex(ssid) < 0; }

bool setWifiShownAtStart(const char* ssid, bool show) {
  int index = hiddenWifiIndex(ssid);
  if (show && index >= 0) {
    int last = --deviceSettings.hiddenWifiCount;
    if (index != last) strlcpy(deviceSettings.hiddenWifi[index], deviceSettings.hiddenWifi[last], 33);
  } else if (!show && index < 0) {
    if (deviceSettings.hiddenWifiCount >= HIDDEN_WIFI_MAX) return false;
    strlcpy(deviceSettings.hiddenWifi[deviceSettings.hiddenWifiCount++], ssid, 33);
  } else {
    return true;   // as it was
  }
  saveDeviceSettings();
  return true;
}

// Adds a network at the front of the list; one with the same name is updated.
// A new name never takes the old password along: whoever can edit the list
// could else send it to a network of their own.
bool addSavedWifi(const char* ssid, const char* password, String& error, const char* oldSsid) {
  size_t length = strlen(ssid);
  if (length == 0 || length > 32) { error = "WiFi name: 1 to 32 characters"; return false; }
  if (password && password[0] && (strlen(password) < 8 || strlen(password) > 63)) { error = "WiFi password: 8 to 63 characters"; return false; }
  bool rename = oldSsid && oldSsid[0] && strcmp(oldSsid, ssid) != 0;
  if (rename && !password) { error = "A new name needs the password again"; return false; }
  int index = savedWifiIndex(rename ? oldSsid : ssid);
  if (rename && index < 0) { error = "not in the list"; return false; }
  if (rename && savedWifiIndex(ssid) >= 0) {   // the new name is in the list already: one of the two goes
    removeSavedWifi(savedWifiIndex(ssid));
    index = savedWifiIndex(oldSsid);
  }
  if (index < 0 && deviceSettings.wifiCount >= SAVED_WIFI_MAX) { error = "The list is full, forget a network first"; return false; }
  SavedWifi network = {};
  if (index >= 0) { network = deviceSettings.wifi[index]; removeSavedWifi(index); }
  strlcpy(network.ssid, ssid, sizeof(network.ssid));
  if (password) strlcpy(network.password, password, sizeof(network.password));
  for (int i = deviceSettings.wifiCount; i > 0; i--) deviceSettings.wifi[i] = deviceSettings.wifi[i - 1];
  deviceSettings.wifi[0] = network;
  deviceSettings.wifiCount++;
  saveDeviceSettings();
  if (rename && !wifiShownAtStart(oldSsid)) {   // the choice goes with the new name
    if (!isKnownWifi(oldSsid)) setWifiShownAtStart(oldSsid, true);
    setWifiShownAtStart(ssid, false);
  }
  return true;
}

bool forgetSavedWifi(const char* ssid) {
  int index = savedWifiIndex(ssid);
  if (index < 0) return false;
  removeSavedWifi(index);
  saveDeviceSettings();
  if (!isKnownWifi(ssid)) setWifiShownAtStart(ssid, true);   // gone for good: nothing to remember
  return true;
}

void loadDeviceSettings() {
  deviceSettings = DeviceSettings();
  JsonDocument doc;
  bool colorMissing = true;   // no /device.json, or one from before bootColor (Nov 2026)
  if (readJsonFile(DEVICE_FILE, doc)) {
    strlcpy(deviceSettings.name, doc["name"] | deviceSettings.name, sizeof(deviceSettings.name));
    readNumber(doc.as<JsonObjectConst>(), "hotspotEnabled", deviceSettings.hotspotEnabled, 0, 1);
    strlcpy(deviceSettings.user, doc["user"] | "", sizeof(deviceSettings.user));
    strlcpy(deviceSettings.password, doc["password"] | "", sizeof(deviceSettings.password));
    loadSavedWifi(doc.as<JsonObjectConst>());
    for (const char* ssid : doc["hideAtStart"].as<JsonArrayConst>()) {
      if (ssid && ssid[0] && deviceSettings.hiddenWifiCount < HIDDEN_WIFI_MAX)
        strlcpy(deviceSettings.hiddenWifi[deviceSettings.hiddenWifiCount++], ssid, 33);
    }
    readNumber(doc.as<JsonObjectConst>(), "uiBrightness", deviceSettings.uiBrightness, 50, 150);
    readNumber(doc.as<JsonObjectConst>(), "uiContrast", deviceSettings.uiContrast, 50, 150);
    readNumber(doc.as<JsonObjectConst>(), "uiSaturation", deviceSettings.uiSaturation, 0, 200);
    readNumber(doc.as<JsonObjectConst>(), "webLogin", deviceSettings.webLogin, 0, 1);
    strlcpy(deviceSettings.bootFont, doc["bootFont"] | deviceSettings.bootFont, sizeof(deviceSettings.bootFont));
    if (pixelFontIndex(deviceSettings.bootFont) < 0) strlcpy(deviceSettings.bootFont, "default", sizeof(deviceSettings.bootFont));   // a removed font (ibmcga, ...): the default
    const char* color = doc["bootColor"] | "";
    if (bootColorIndex(color) >= 0) {
      strlcpy(deviceSettings.bootColor, color, sizeof(deviceSettings.bootColor));
      colorMissing = false;
    }
  }
  makeHostname(deviceSettings.name, deviceSettings.hostname, sizeof(deviceSettings.hostname));
  // A board without a boot color (new, or flashed before there was one) picks
  // its own once and keeps it: the same draw as tools/flash.py.
  if (colorMissing) strlcpy(deviceSettings.bootColor, pickBootColor(), sizeof(deviceSettings.bootColor));
  if (colorMissing) saveDeviceSettings();
}
