/* ----------------------------------------------------------------------
   Settings over the USB cable

   The way back in when the board can not be reached over WiFi: whoever holds
   the cable can flash the board anyway, so nothing is asked. Passwords can be
   set, never read. Used by tools/usb_settings.html, also by hand in a serial
   monitor (115200 baud, one JSON command per line):

     {"cmd":"status"}
     {"cmd":"wifi-add","ssid":"Name","password":"secret123"}
     {"cmd":"wifi-forget","ssid":"Name"}
     {"cmd":"hotspot","on":true}
     {"cmd":"wifi-add","ssid":"New","old":"Name","password":"secret123"}   rename
     {"cmd":"wifi-show","ssid":"Name","show":false}   name + IP on the start screen
     {"cmd":"login","on":true}      web page login (asked on the board's own WiFi)
     {"cmd":"login-reset"}          web page login off, own user + password gone
     {"cmd":"name","name":"matrix3479"}
     {"cmd":"restart"}              changes apply after it

   Answers are lines starting with "USB " (the rest of the output is the log).
------------------------------------------------------------------------- */

#include <WiFi.h>
#include "settings.h"

static void usbReply(const JsonDocument& reply) {
  String line = "\nUSB ";   // on its own line, also after half a log line
  String json;
  serializeJson(reply, json);
  Serial.println(line + json);
}

static void usbStatus(JsonDocument& reply) {
  bool connected = WiFi.status() == WL_CONNECTED;
  reply["name"] = deviceSettings.name;
  reply["hostname"] = deviceSettings.hostname;
  reply["boardId"] = boardId();
  knownWifiToJson(reply["wifi"].to<JsonArray>(), true);
  reply["wifiConnected"] = connected ? WiFi.SSID() : String();
  reply["ip"] = connected ? WiFi.localIP().toString() : WiFi.softAPIP().toString();
  reply["hotspotEnabled"] = deviceSettings.hotspotEnabled;
  reply["hotspotOn"] = wifiHotspotIsOn();
  reply["webLogin"] = deviceSettings.webLogin;
  reply["ownLogin"] = deviceHasPassword();
}

static void runUsbCommand(const char* line) {
  JsonDocument doc, reply;
  String error;
  const char* command = deserializeJson(doc, line) ? "" : doc["cmd"] | "";
  reply["cmd"] = command;
  StateLock lock;
  if (strcmp(command, "status") == 0) {
    usbStatus(reply);
  } else if (strcmp(command, "wifi-add") == 0) {
    const char* password = doc["password"].is<const char*>() ? doc["password"].as<const char*>() : nullptr;
    addSavedWifi(doc["ssid"] | "", password, error, doc["old"] | "");
  } else if (strcmp(command, "wifi-forget") == 0) {
    if (!forgetSavedWifi(doc["ssid"] | "")) error = "not in the list";
  } else if (strcmp(command, "wifi-show") == 0 && doc["show"].is<bool>()) {
    const char* ssid = doc["ssid"] | "";
    if (!isKnownWifi(ssid)) error = "not in the list";
    else if (!setWifiShownAtStart(ssid, doc["show"].as<bool>())) error = "The list is full";
  } else if (strcmp(command, "hotspot") == 0 && doc["on"].is<bool>()) {
    deviceSettings.hotspotEnabled = doc["on"].as<bool>() ? 1 : 0;
    saveDeviceSettings();
  } else if (strcmp(command, "login") == 0 && doc["on"].is<bool>()) {
    deviceSettings.webLogin = doc["on"].as<bool>() ? 1 : 0;
    if (!deviceSettings.webLogin) deviceSettings.user[0] = deviceSettings.password[0] = 0;   // else the own one keeps it on
    saveDeviceSettings();
  } else if (strcmp(command, "login-reset") == 0) {
    deviceSettings.webLogin = 0;
    deviceSettings.user[0] = deviceSettings.password[0] = 0;
    saveDeviceSettings();
  } else if (strcmp(command, "name") == 0) {
    String name = String(doc["name"] | "");
    name.trim();
    if (name.length() == 0 || name.length() >= sizeof(deviceSettings.name)) {
      error = "name: 1 to 24 characters";
    } else {
      strlcpy(deviceSettings.name, name.c_str(), sizeof(deviceSettings.name));
      makeHostname(deviceSettings.name, deviceSettings.hostname, sizeof(deviceSettings.hostname));
      saveDeviceSettings();
    }
  } else if (strcmp(command, "restart") == 0) {
    saveAllAndRestart(500);
  } else {
    error = "commands: status, wifi-add, wifi-forget, wifi-show, hotspot, login, login-reset, name, restart";
  }
  reply["ok"] = error.length() == 0;
  if (error.length()) reply["error"] = error;
  usbReply(reply);
}

// Called by the web task: collects a line, never waits.
void handleUsbConsole() {
  static char line[320];
  static size_t length = 0;
  static bool tooLong = false;
  while (Serial.available() > 0) {
    char c = Serial.read();
    if (c != '\n' && c != '\r') {
      if (length < sizeof(line) - 1) line[length++] = c;
      else tooLong = true;
      continue;
    }
    line[length] = 0;
    if (length && !tooLong) runUsbCommand(line);
    length = 0;
    tooLong = false;
  }
}
