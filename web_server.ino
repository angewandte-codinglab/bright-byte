/* ----------------------------------------------------------------------
   Web server - the backend of the web interface

   The page itself lives in web_page.h. It talks to the device with small
   JSON requests:

     GET  /state              current visual + panel settings, schedule, the picture
     POST /set                change visual settings (only the keys you send)
     POST /panel              change panel settings (in RAM only)
     POST /panel/save         write all settings to flash now (panels, schedule, brightness); an error if that failed
     POST /image?x=&y=&w=&h=&show=1   pixel editor: a rectangle of its picture, the body is the
                              RGB rows as base64; show=1 also puts the picture on the panels
     ws://<board>:81/stream   pixel editor live: the same pictures as binary frames over one open
                              connection (pixel_stream.cpp); /state "image.stream" has port + token
     POST /image/show         {"show":0|1}: the pixel editor's picture on the panels (0: the waiting screen)
     GET  /drawings           names of the drawings saved on the board
     GET  /drawing?index=N    one saved drawing, as the page saved it
     POST /drawing/current    {index}: the drawing open in the page (-1 none), its steps play on startup
     POST /drawing/save       the drawing (JSON with "name" and the layers), replaces one with the same name
     POST /drawing/playback   {speed, realtime, loop, direction 0-2}: the Playback settings of the open drawing, used on startup
     POST /drawing/delete     {"index"}
     POST /schedule           change the on/off schedule (only the keys you send),
                              GET /state has it under "schedule"
     GET  /device             name, hotspot on/off, user (never the password)
     POST /wifi/add           {"ssid","password"?,"old"?}; /wifi/forget {"ssid"}; /wifi/show {"ssid","show"}
     POST /device/save        {"name","hotspotEnabled","webLogin","bootFont","bootColor","user","password"}; restarts only
                              when name, own network or login changed (reply "restarting")
                              (bootColor: white, blue, forest, gold or mixed; tools/flash.py sets it with the new id)
     POST /device/bootpreview {"bootFont"}: the boot screen with that font on the panels for 3 s, not saved
     GET  /boot/tune          the boot screen's values (boot_defaults.h, maybe changed live), colors, test mode
     POST /boot/tune          {"tune":{key:number},"palette":[{"name","color":"#rrggbb"}],"mixedPercent","previewColor"}:
                              live, not saved (a reboot brings the defaults back); tools/boot_admin.py
     POST /boot/show          {"mode":"off|screen|outro|loop|colors","font","newStar","waitMs","page","colorsText"}:
                              the boot screen held on the panels to try the values out (off: back to the picture)
     POST /device/ui          {"uiBrightness","uiContrast","uiSaturation"}: look of the page, saved, no restart
     POST /reboot
------------------------------------------------------------------------- */

#include <WiFi.h>
#include <WebServer.h>
#include "settings.h"
#include "web_page.h"

WebServer server(80);

// Panel settings are changed live in RAM and only written to flash when the
// user presses "Save panel settings" (or reboots), never on every slider move.
static bool panelSettingsUnsaved = false;
static bool restartPending = false;
static unsigned long restartAtMs = 0;

void requestRestart(unsigned long delayMs) {
  restartPending = true;
  restartAtMs = millis() + delayMs;
}

bool restartIsDue() {
  return restartPending && (long)(millis() - restartAtMs) >= 0;
}

/* ---- helpers ---- */

/* The answer of a handler. Handlers run with the state lock (Matrix.ino), so
   loop() - the show - waits for them. Sending can take long on a weak WiFi, so a
   handler only leaves its answer here and route() sends it once the lock is free. */
static bool replyIsWaiting = false;
static int replyStatus = 200;
static const char* replyType = "";   // always a fixed text like "application/json"
static String replyText;

static void webReply(int status, const char* type, const String& text) {
  replyStatus = status;
  replyType = type;
  replyText = text;
  replyIsWaiting = true;
}

static void sendWaitingReply() {
  if (!replyIsWaiting) return;
  replyIsWaiting = false;
  server.send(replyStatus, replyType, replyText);
  replyText = String();   // give the memory back
}

static void sendJson(const JsonDocument& doc, int code = 200) {
  String text;
  serializeJson(doc, text);
  webReply(code, "application/json", text);
}

static void sendOk() { webReply(200, "application/json", "{\"ok\":true}"); }
static void sendError(const char* message) {
  JsonDocument doc;   // serializeJson escapes quotes and backslashes of the message
  doc["ok"] = false;
  doc["error"] = message;
  String text;
  serializeJson(doc, text);
  webReply(400, "application/json", text);
}

// Reads the JSON body of a POST request. False (and an error reply) if invalid.
static bool readBody(JsonDocument& doc) {
  if (deserializeJson(doc, server.arg("plain"))) {
    sendError("invalid json");
    return false;
  }
  return true;
}

/* ---- state ---- */

static void handleState() {
  JsonDocument doc;
  visualSettingsToJson(visualSettings, doc["settings"].to<JsonObject>());
  panelSettingsToJson(panelSettings, doc["panel"].to<JsonObject>());
  pixelImageStatusToJson(doc["image"].to<JsonObject>());
  pixelStreamToJson(doc["image"]["stream"].to<JsonObject>());
  scheduleStatusToJson(doc["schedule"].to<JsonObject>());
  motionStatusToJson(doc["motion"].to<JsonObject>());
  doc["restartPending"] = restartPending;
  doc["panelUnsaved"] = panelSettingsUnsaved;
  doc["panelFellBack"] = panelFellBack;
  doc["panelCountRunning"] = panelSettings.panelCount;
  doc["ip"] = WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString() : WiFi.softAPIP().toString();
  sendJson(doc);
}

// Name, own network and password are in /device.json. The password is only ever
// received: an empty "user" removes the password, a missing "password" keeps it.
static void handleDevice() {
  JsonDocument doc;
  doc["name"] = deviceSettings.name;
  doc["hostname"] = deviceSettings.hostname;
  doc["hotspotEnabled"] = deviceSettings.hotspotEnabled;
  doc["user"] = deviceSettings.user;
  doc["hasPassword"] = deviceHasPassword();
  knownWifiToJson(doc["wifi"].to<JsonArray>(), false);
  bool connected = WiFi.status() == WL_CONNECTED;
  bool isPrivate = connected && isPrivateWifi(WiFi.SSID());
  doc["wifiConnected"] = connected && !isPrivate ? WiFi.SSID() : String();
  doc["wifiPrivate"] = isPrivate;
  doc["uiBrightness"] = deviceSettings.uiBrightness;
  doc["uiContrast"] = deviceSettings.uiContrast;
  doc["uiSaturation"] = deviceSettings.uiSaturation;
  doc["bootFont"] = deviceSettings.bootFont;
  doc["bootColor"] = deviceSettings.bootColor;
  doc["webLogin"] = deviceSettings.webLogin;
  doc["boardId"] = boardId();
  sendJson(doc);
}

// The look of the page (brightness, contrast, saturation): saved right away, no
// restart. The page sends it 5 s after the last slider move.
static void handleDeviceUi() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  JsonObjectConst in = doc.as<JsonObjectConst>();
  readNumber(in, "uiBrightness", deviceSettings.uiBrightness, 50, 150);
  readNumber(in, "uiContrast", deviceSettings.uiContrast, 50, 150);
  readNumber(in, "uiSaturation", deviceSettings.uiSaturation, 0, 200);
  saveDeviceSettings();
  sendOk();
}

static void handleBootPreview() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  const char* font = doc["bootFont"] | "default";
  if (pixelFontIndex(font) < 0) { sendError("bootFont: unknown font"); return; }
  String line1, line2;
  bootStatusLines(line1, line2);
  showBootPreview(font, line1.c_str(), line2.c_str());
  sendOk();
}

static void handleBootTuneGet() {
  JsonDocument doc;
  bootTuneToJson(doc.to<JsonObject>());
  sendJson(doc);
}

static void handleBootTuneSet() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  String error;
  if (!bootTuneFromJson(doc.as<JsonObjectConst>(), error)) { sendError(error.c_str()); return; }
  JsonDocument reply;
  reply["ok"] = true;
  bootTuneToJson(reply.as<JsonObject>());
  sendJson(reply);
}

static void handleBootShow() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  const char* mode = doc["mode"] | "screen";
  const char* font = doc["font"] | deviceSettings.bootFont;
  if (pixelFontIndex(font) < 0) { sendError("font: unknown font"); return; }
  String line1, line2;   // the status lines of a real boot
  bootStatusLines(line1, line2);
  bool ok = startBootTest(mode, font, line1.c_str(), line2.c_str(), doc["newStar"] | false,
                          doc["waitMs"] | -1L, doc["page"] | -1, doc["colorsText"] | -1);
  if (!ok) { sendError("mode: off, screen, outro, loop, colors or waiting"); return; }
  sendOk();
}

static void handleDeviceSave() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  DeviceSettings next = deviceSettings;
  if (!doc["name"].isNull()) {
    String name = String(doc["name"] | "");
    name.trim();
    if (name.length() == 0 || name.length() >= sizeof(next.name)) { sendError("name: 1 to 24 characters"); return; }
    strlcpy(next.name, name.c_str(), sizeof(next.name));
  }
  readNumber(doc.as<JsonObjectConst>(), "hotspotEnabled", next.hotspotEnabled, 0, 1);
  readNumber(doc.as<JsonObjectConst>(), "webLogin", next.webLogin, 0, 1);
  if (!doc["bootFont"].isNull()) {
    const char* font = doc["bootFont"] | "default";
    if (pixelFontIndex(font) < 0) { sendError("bootFont: unknown font"); return; }
    strlcpy(next.bootFont, font, sizeof(next.bootFont));
  }
  if (!doc["bootColor"].isNull()) {
    const char* color = doc["bootColor"] | "";
    if (bootColorIndex(color) < 0) { sendError("bootColor: a name of the boot colors (boot_defaults.h) or mixed"); return; }
    strlcpy(next.bootColor, color, sizeof(next.bootColor));
  }
  if (!doc["user"].isNull()) {
    String user = String(doc["user"] | "");
    user.trim();
    if (user.length() >= sizeof(next.user)) { sendError("user: at most 24 characters"); return; }
    strlcpy(next.user, user.c_str(), sizeof(next.user));
    if (user.length() == 0) next.password[0] = 0;   // no user = no password
  }
  if (!doc["password"].isNull() && next.user[0]) {
    String password = String(doc["password"] | "");
    if (password.length() < 4 || password.length() >= sizeof(next.password)) { sendError("password: 4 to 40 characters"); return; }
    strlcpy(next.password, password.c_str(), sizeof(next.password));
  }
  if (next.user[0] && !next.password[0]) { sendError("password missing"); return; }
  // only the name, the own network and the login apply after a restart; the boot
  // font and the boot color are just saved (they show at the next boot anyway)
  bool restart = strcmp(next.name, deviceSettings.name) != 0
              || next.hotspotEnabled != deviceSettings.hotspotEnabled
              || next.webLogin != deviceSettings.webLogin
              || strcmp(next.user, deviceSettings.user) != 0
              || strcmp(next.password, deviceSettings.password) != 0;
  deviceSettings = next;
  makeHostname(deviceSettings.name, deviceSettings.hostname, sizeof(deviceSettings.hostname));
  saveDeviceSettings();
  JsonDocument reply;
  reply["ok"] = true;
  reply["hostname"] = deviceSettings.hostname;
  reply["restarting"] = restart;
  sendJson(reply);
  if (!restart) return;
  saveAllAndRestart(800);
}

// A network added while the board is on a WiFi is just saved. Without one (on
// the board's own WiFi) it restarts and joins.
static void handleWifiAdd() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  String ssid = String(doc["ssid"] | "");
  const char* password = doc["password"].is<const char*>() ? doc["password"].as<const char*>() : nullptr;
  String error;
  if (!addSavedWifi(ssid.c_str(), password, error, doc["old"] | "")) { sendError(error.c_str()); return; }
  bool restart = WiFi.status() != WL_CONNECTED;
  JsonDocument reply;
  reply["ok"] = true;
  reply["restarting"] = restart;
  sendJson(reply);
  if (!restart) return;
  saveAllAndRestart(800);
}

static void handleWifiForget() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  if (!forgetSavedWifi(doc["ssid"] | "")) { sendError("not in the list"); return; }
  sendOk();
}

// only saved ones: the private ones of secrets.h are set over USB
static void handleWifiShow() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  const char* ssid = doc["ssid"] | "";
  bool saved = false;
  for (int i = 0; i < deviceSettings.wifiCount; i++) saved = saved || strcmp(deviceSettings.wifi[i].ssid, ssid) == 0;
  if (!saved) { sendError("not in the list"); return; }
  if (!setWifiShownAtStart(ssid, doc["show"] | true)) { sendError("The list is full, forget a network first"); return; }
  sendOk();
}

static void handleSet() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  visualSettingsFromJson(doc.as<JsonObjectConst>(), visualSettings);
  noteLastContentChanged();   // the brightness: kept with the last content
  sendOk();
}

static void handlePanel() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  bool needsReboot = panelSettingsFromJson(doc.as<JsonObjectConst>(), panelSettings);
  panelSettingsUnsaved = true;   // kept in RAM until saved
  JsonDocument reply;
  reply["ok"] = true;
  reply["needsReboot"] = needsReboot;
  sendJson(reply);
}

/* ---- pixel editor ---- */

static void sendImageReply() {
  JsonDocument reply;
  reply["ok"] = true;
  pixelImageStatusToJson(reply["image"].to<JsonObject>());
  sendJson(reply);
}

static void handleImage() {
  String error;
  if (!writePixelImage(server.arg("x").toInt(), server.arg("y").toInt(), server.arg("w").toInt(),
                       server.arg("h").toInt(), server.arg("plain"), error)) return sendError(error.c_str());
  if (server.arg("show") == "1") showPixelImage();
  sendImageReply();
}

static void handleImageShow() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  if ((doc["show"] | 0) == 1) showPixelImage();
  else hidePixelImage();
  sendImageReply();
}

static void handleDrawings() {
  JsonDocument doc;
  drawingListToJson(doc.to<JsonArray>());
  sendJson(doc);
}

static void handleDrawing() {
  String text;
  if (!readDrawing(server.arg("index").toInt(), text)) return sendError("no such drawing");
  setCurrentDrawing(server.arg("index").toInt());   // opened in the page: its steps play on startup
  webReply(200, "application/json", text);
}

static void handleDrawingSave() {
  String error;
  int index = saveDrawing(server.arg("plain"), error);
  if (index < 0) return sendError(error.c_str());
  JsonDocument reply;
  reply["ok"] = true;
  reply["index"] = index;
  sendJson(reply);
}

// the page has no drawing of the board open any more (new drawing, a file): nothing plays on startup
static void handleDrawingCurrent() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  setCurrentDrawing(doc["index"] | -1);
  sendOk();
}

static void handleDrawingPlayback() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  setPlaybackSettings(doc["speed"] | 4, doc["realtime"] | 1, doc["loop"] | 0, doc["direction"] | 0);
  sendOk();
}

static void handleDrawingDelete() {
  JsonDocument doc;
  if (!readBody(doc)) return;
  if (!deleteDrawing(doc["index"] | -1)) return sendError("no such drawing");
  sendOk();
}

/* ---- restart ---- */

void saveAllAndRestart(unsigned long delayMs) {
  if (panelSettingsUnsaved) savePanelSettings();   // the reboot applies them, so keep them
  saveScheduleSettingsNow();                       // a change from the last 2 seconds
  writeLastContentNow();                           // and brightness, colors ... from the last 30
  requestRestart(delayMs);
}

/* ---- setup ---- */

// Every request on the board's own WiFi asks for the login (when one is set, see
// loginRequired()); on a known WiFi nothing is asked.
// Another web site open in the same browser must not reach the board: it names
// its own address as Origin (and, with DNS tricks, as Host). Scripts such as
// tools/flash.py send no Origin.
static bool fromOwnPage() {
  String host = server.hostHeader();
  String origin = server.header("Origin");
  if (origin.length() && !origin.equalsIgnoreCase("http://" + host)) return false;
  int colon = host.indexOf(':');
  if (colon >= 0) host.remove(colon);
  host.toLowerCase();
  IPAddress ip;
  String name = deviceSettings.hostname;
  return host.length() == 0 || ip.fromString(host) || host == name || host.startsWith(name + ".");
}

static bool allowed() {
  if (!fromOwnPage()) { server.send(403, "text/plain", "forbidden"); return false; }
  if (!loginRequired() || server.authenticate(loginUser().c_str(), loginPassword().c_str())) return true;
  server.requestAuthentication(BASIC_AUTH, "bright-byte");
  return false;
}

// A request that reads or changes settings, the picture or files: the handler runs with
// the state lock, its answer (webReply) goes out after the lock is free again.
static void route(const char* path, HTTPMethod method, WebServer::THandlerFunction handler) {
  server.on(path, method, [handler]() {
    if (!allowed()) return;
    replyIsWaiting = false;
    {
      StateLock lock;
      handler();
    }
    sendWaitingReply();
  });
}

// The page itself (fixed texts in flash): no lock, the show goes on while it loads.
static void routePage(const char* path, const char* type, const char* content) {
  server.on(path, HTTP_GET, [type, content]() { if (allowed()) server.send_P(200, type, content); });
}

void setupWebServer() {
  // the page: its first load after a boot ends the boot screen (the outro, hub75.ino)
  server.on("/", HTTP_GET, []() { if (allowed()) { askBootOutro(); server.send_P(200, "text/html", PAGE_HTML); } });
  server.on("/settings", HTTP_GET, []() { if (allowed()) server.send_P(200, "text/html", PAGE_HTML); });
  routePage("/style.css", "text/css", PAGE_CSS);
  routePage("/app.js", "application/javascript", PAGE_JS);
  // the pixel fonts, only fetched when the pixel editor's Text tool is used
  routePage("/fonts.js", "application/javascript", PAGE_FONTS);
  // LICENSE + THIRD_PARTY_LICENSES: the notices that have to travel with a flashed board
  routePage("/licenses", "text/plain; charset=utf-8", PAGE_LICENSES);
  route("/state", HTTP_GET, handleState);
  route("/device", HTTP_GET, handleDevice);
  route("/device/save", HTTP_POST, handleDeviceSave);
  route("/wifi/add", HTTP_POST, handleWifiAdd);
  route("/wifi/forget", HTTP_POST, handleWifiForget);
  route("/wifi/show", HTTP_POST, handleWifiShow);
  route("/device/ui", HTTP_POST, handleDeviceUi);
  route("/device/bootpreview", HTTP_POST, handleBootPreview);
  route("/boot/tune", HTTP_GET, handleBootTuneGet);
  route("/boot/tune", HTTP_POST, handleBootTuneSet);
  route("/boot/show", HTTP_POST, handleBootShow);
  route("/set", HTTP_POST, handleSet);
  route("/panel", HTTP_POST, handlePanel);
  route("/motion", HTTP_GET, []() {   // the page polls this while the pen is on
    JsonDocument doc;
    motionStatusToJson(doc.to<JsonObject>());
    sendJson(doc);
  });
  route("/motion/level", HTTP_POST, []() { levelMotionHere(); sendOk(); });

  route("/image", HTTP_POST, handleImage);
  route("/image/show", HTTP_POST, handleImageShow);
  route("/image/stream", HTTP_POST, []() {   // Pixels was opened: the live stream starts (port 81, pixel_stream.cpp)
    startPixelStream();
    JsonDocument reply;
    reply["ok"] = true;
    pixelStreamToJson(reply["stream"].to<JsonObject>());   // no token: it did not start, the page uses POST /image
    sendJson(reply);
  });
  route("/drawings", HTTP_GET, handleDrawings);
  route("/drawing", HTTP_GET, handleDrawing);
  route("/drawing/save", HTTP_POST, handleDrawingSave);
  route("/drawing/current", HTTP_POST, handleDrawingCurrent);
  route("/drawing/playback", HTTP_POST, handleDrawingPlayback);
  route("/drawing/delete", HTTP_POST, handleDrawingDelete);

  route("/panel/save", HTTP_POST, []() {
    bool panelSaved = savePanelSettings();
    if (panelSaved) panelSettingsUnsaved = false;
    bool scheduleSaved = saveScheduleSettingsNow();
    bool contentSaved = writeLastContentNow();   // the brightness and the picture
    if (!panelSaved || !scheduleSaved || !contentSaved) { sendError("the storage could not be written"); return; }
    sendOk();
  });

  route("/schedule", HTTP_POST, []() {
    JsonDocument doc;
    if (!readBody(doc)) return;
    changeSchedule(doc.as<JsonObjectConst>());
    sendOk();
  });

  route("/reboot", HTTP_POST, []() {
    sendOk();
    saveAllAndRestart(500);
  });

  server.onNotFound([]() { if (allowed()) server.send(404, "text/plain", "not found"); });
  static const char* wantedHeaders[] = { "Origin" };
  server.collectHeaders(wantedHeaders, 1);
  server.begin();
  Serial.println("[OK] web server started");
}

void handleWebServer() {
  server.handleClient();
}
