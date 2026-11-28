/* ----------------------------------------------------------------------
   Device settings: name on the network, own WiFi network on/off, user + password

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
  doc["wifiSsid"] = deviceSettings.wifiSsid;
  doc["wifiPassword"] = deviceSettings.wifiPassword;
  doc["uiBrightness"] = deviceSettings.uiBrightness;
  doc["uiContrast"] = deviceSettings.uiContrast;
  doc["uiSaturation"] = deviceSettings.uiSaturation;
  doc["bootFont"] = deviceSettings.bootFont;
  doc["bootColor"] = deviceSettings.bootColor;
  doc["webLogin"] = deviceSettings.webLogin;
  writeJsonFile(DEVICE_FILE, doc);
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
    strlcpy(deviceSettings.wifiSsid, doc["wifiSsid"] | "", sizeof(deviceSettings.wifiSsid));   // old files: none
    strlcpy(deviceSettings.wifiPassword, doc["wifiPassword"] | "", sizeof(deviceSettings.wifiPassword));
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
