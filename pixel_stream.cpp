/* ----------------------------------------------------------------------
   PIXEL STREAM  -  the live line from the pixel editor to the panels

   POST /image (web_server.ino) opens a new connection for every change: the
   Arduino WebServer always closes it after the answer. While the Pixels tab is
   open the page keeps one WebSocket open instead, on port 81 (ESP-IDF's own
   http server, it has WebSockets built in), and sends the changes as raw
   binary frames, about 30 a second at most (pixel_image.ino reads them):

     'R' x y w h + RGB rows          a rectangle
     'S' (y x n + n RGB pixels) ...  only the pixels that changed

   Each frame is answered with a short text {"ok","v","shown"} (the page sends
   the next one when the answer came, at most 2 open). Only the newest picture
   counts: loop() presents it once per pass as before, so many frames cost the
   panels nothing extra. When the socket closes the page goes back to POST.

   Login: the browser does not send the login of port 80 to port 81, so with a
   login the page brings the random token made at its start (/state, which needs the
   login) in the address: ws://<board>:81/stream?t=<token>.

   The server starts when the page first opens Pixels (POST /image/stream), not
   at boot. It then stays on.

   Memory: one frame buffer the size of the picture (PSRAM), the server's task
   (6 KB stack) and 2 sockets; a dead third connection (a phone asleep, a closed
   tab) pushes out the oldest one.

   A file of its own (.cpp, not .ino): esp_http_server.h and the Arduino
   WebServer.h both define HTTP_ANY.
------------------------------------------------------------------------- */

#include "settings.h"
#include <esp_http_server.h>
#include <esp_heap_caps.h>
#include <esp_random.h>

static httpd_handle_t streamServer = nullptr;
static uint8_t* frameBuffer = nullptr;   // only the server's task uses it
static size_t frameCapacity = 0;
static char streamToken[17] = "";
static uint32_t stackLeft = 0xFFFFFFFF;   // the least stack the server's task had left, in bytes

// the biggest frame: the whole picture as a rectangle ('S' frames are only sent when smaller)
static size_t biggestFrame() {
  int height = displayPixelHeight();
  return height > 0 ? 9 + (size_t)MATRIX_WIDTH * height * 3 : 0;
}

static bool ensureFrameBuffer() {
  size_t need = biggestFrame();
  if (need == 0) return false;
  if (frameBuffer && frameCapacity >= need) return true;
  free(frameBuffer);
  frameBuffer = (uint8_t*)heap_caps_malloc(need, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  if (!frameBuffer) frameBuffer = (uint8_t*)malloc(need);
  frameCapacity = frameBuffer ? need : 0;
  return frameBuffer != nullptr;
}

static bool tokenMatches(httpd_req_t* req) {
  char query[64], given[24];
  return httpd_req_get_url_query_str(req, query, sizeof(query)) == ESP_OK
      && httpd_query_key_value(query, "t", given, sizeof(given)) == ESP_OK
      && strcmp(given, streamToken) == 0;
}

static esp_err_t sendText(httpd_req_t* req, const char* text) {
  httpd_ws_frame_t out = {};
  out.type = HTTPD_WS_TYPE_TEXT;
  out.payload = (uint8_t*)text;
  out.len = strlen(text);
  return httpd_ws_send_frame(req, &out);
}

// ESP_FAIL closes the socket (the page goes back to POST and tries again later)
static esp_err_t streamHandler(httpd_req_t* req) {
  if (req->method == HTTP_GET) {   // the handshake is done: a new connection
    return !loginActive() || tokenMatches(req) ? ESP_OK : ESP_FAIL;
  }
  httpd_ws_frame_t frame = {};
  if (httpd_ws_recv_frame(req, &frame, 0) != ESP_OK) return ESP_FAIL;   // only the length
  if (frame.type != HTTPD_WS_TYPE_BINARY || !frame.final || frame.len == 0) return ESP_FAIL;
  if (!ensureFrameBuffer() || frame.len > frameCapacity) return ESP_FAIL;
  frame.payload = frameBuffer;
  if (httpd_ws_recv_frame(req, &frame, frame.len) != ESP_OK) return ESP_FAIL;

  // the lock only for the copy (loop() waits a few microseconds)
  const char* error = nullptr;
  bool ok, shown;
  uint32_t version;
  {
    StateLock lock;
    ok = applyPixelStreamFrame(frameBuffer, frame.len, error);
    shown = pixelImageIsShown();
    version = pixelImageVersion();
  }
  uint32_t left = uxTaskGetStackHighWaterMark(nullptr);   // this runs in the server's task
  if (left < stackLeft) stackLeft = left;
  char reply[112];
  if (ok) snprintf(reply, sizeof(reply), "{\"ok\":true,\"v\":%u,\"shown\":%s}", (unsigned)version, shown ? "true" : "false");
  else snprintf(reply, sizeof(reply), "{\"ok\":false,\"error\":\"%s\"}", error ? error : "?");   // fixed texts, no quotes
  return sendText(req, reply);
}

void startPixelStream() {
  if (streamServer) return;
  snprintf(streamToken, sizeof(streamToken), "%08lx%08lx", (unsigned long)esp_random(), (unsigned long)esp_random());
  httpd_config_t config = HTTPD_DEFAULT_CONFIG();
  config.server_port = STREAM_PORT;
  config.ctrl_port = 32768 + STREAM_PORT;   // the server's own UDP port inside the board
  config.max_open_sockets = 2;
  config.lru_purge_enable = true;          // a dead connection makes room for a new one
  config.max_uri_handlers = 1;
  config.stack_size = 6 * 1024;
  config.core_id = 0;                      // with the web task and WiFi; loop() draws on core 1
  config.task_priority = 2;
  httpd_uri_t uri = {};
  uri.uri = "/stream";
  uri.method = HTTP_GET;
  uri.handler = streamHandler;
  uri.is_websocket = true;
  if (httpd_start(&streamServer, &config) != ESP_OK) {
    streamServer = nullptr;
    Serial.println("[FAIL] pixel stream did not start (the page uses POST /image)");
    return;
  }
  httpd_register_uri_handler(streamServer, &uri);
  Serial.printf("[OK] pixel stream on port %u\n", (unsigned)STREAM_PORT);
}

// for the [CORES] line: 0 until the first frame
uint32_t pixelStreamStackLeft() { return stackLeft == 0xFFFFFFFF ? 0 : stackLeft; }

void pixelStreamToJson(JsonObject out) {
  out["port"] = STREAM_PORT;
  if (streamServer) out["token"] = streamToken;   // none: not started yet, the page asks for it (POST /image/stream)
}
