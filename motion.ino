/* ----------------------------------------------------------------------
   MOTION  -  the MatrixPortal's motion sensor: the motion pen of the Pixels tab.

   The board has an LIS3DH accelerometer on I2C (SDA 16, SCL 17, address
   0x19, 0x18 on some boards). It measures acceleration including gravity,
   so it sees how the board is tilted. It is not a gyro: turning the board
   around the up-down axis (a compass heading) can not be seen.

   Section "Motion" on the page (PanelSettings, saved for the device):
     motionEnabled      the sensor is read (off by default)
     motionSensitivity  1 - 100
     motionMouseMode    0 = tilt moves the pen (like a ball rolling downhill),
                        1 = tilt points: the angle is the position
     motionSwapXY / motionFlipX / motionFlipY: how the board sits behind the panels

   The UP and DOWN buttons of the board (GPIO 6 / 7, pressed = low).
   Pixels (the pixel editor's picture is shown): tilting moves a pen over the
   drawing (mode and sensitivity count), the page draws with it while DOWN is
   held, UP switches Motion on / off (not saved: Save device settings keeps
   it). The pen is a dot on the panels.

   Everything here runs in loop() (core 1), never in the web task: the web
   page only gets the values read last.
------------------------------------------------------------------------- */

#include <Wire.h>
#include "settings.h"

const uint8_t LIS3DH_WHO_AM_I = 0x0F, LIS3DH_ID = 0x33;
const uint8_t LIS3DH_CTRL_REG1 = 0x20, LIS3DH_CTRL_REG4 = 0x23, LIS3DH_OUT_X_L = 0x28;
const unsigned long MOTION_READ_MS = 10;          // the sensor makes 100 values a second
const unsigned long MOTION_RETRY_MS = 5000;       // no sensor: look again this often
const float STANDARD_GRAVITY = 9.80665f;

static bool motionWireStarted = false;
static uint8_t motionAddress = 0;                 // 0 = no sensor found (yet)
static unsigned long motionLookedAtMs = 0;
static unsigned long motionReadAtMs = 0;
static int motionFailedReads = 0;

static float motionNow[3] = {0, 0, 0};            // m/s2 along the picture: x right, y down, z out of the front
static float motionSmooth[3] = {0, 0, 0};         // the same, smoothed: for the mouse (in g)
static bool  motionHasValue = false;
static float levelUp[3] = {0, 0, 1};              // "up" when the mouse is at rest (Level), unit vector
static bool  levelWanted = true;                  // take the next value as level
static float mouseAt[2] = {0, 0};
static bool  mouseCentered = false;
static int   cursorShownAt[2] = {-1, -1};

// the buttons: debounced
const unsigned long BUTTON_SETTLE_MS = 20;        // a change must hold this long (contacts bounce)
const uint8_t BUTTON_PINS[2] = {PIN_BUTTON_UP, PIN_BUTTON_DOWN};
static bool buttonsStarted = false;
static bool buttonDown[2] = {false, false};       // debounced
static bool buttonRaw[2] = {false, false};
static unsigned long buttonChangedAtMs[2] = {0, 0};
static int  buttonLastPressed = 0;                // 0 = UP (LEFT), 1 = DOWN (RIGHT)
static int  buttonPresses = 0, buttonReleases = 0;

static bool motionWrite(uint8_t reg, uint8_t value) {
  Wire.beginTransmission(motionAddress);
  Wire.write(reg);
  Wire.write(value);
  return Wire.endTransmission() == 0;
}

static int motionReadRegister(uint8_t address, uint8_t reg) {
  Wire.beginTransmission(address);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return -1;
  if (Wire.requestFrom(address, (uint8_t)1) != 1) return -1;
  return Wire.read();
}

// Looks for the LIS3DH and starts it: 100 values a second, +-2 g, 12 bits.
static bool startMotionSensor() {
  if (!motionWireStarted) {
    Wire.begin(SDA, SCL, 400000);
    Wire.setTimeOut(10);   // ms: a missing sensor must not hold up the frames
    motionWireStarted = true;
  }
  motionAddress = 0;
  for (uint8_t address : {(uint8_t)0x19, (uint8_t)0x18}) {
    if (motionReadRegister(address, LIS3DH_WHO_AM_I) == LIS3DH_ID) { motionAddress = address; break; }
  }
  if (!motionAddress) return false;
  // CTRL_REG1: 100 Hz, normal mode, x y z on. CTRL_REG4: values updated as a whole, high resolution, +-2 g
  if (!motionWrite(LIS3DH_CTRL_REG1, 0x57) || !motionWrite(LIS3DH_CTRL_REG4, 0x88)) { motionAddress = 0; return false; }
  Serial.printf("[MOTION] LIS3DH found at 0x%02X\n", motionAddress);
  motionFailedReads = 0;
  return true;
}

// The board's own axes, in g. False when the sensor did not answer.
static bool readMotionSensor(float* g) {
  Wire.beginTransmission(motionAddress);
  Wire.write(LIS3DH_OUT_X_L | 0x80);   // 0x80: read the next registers too
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(motionAddress, (uint8_t)6) != 6) return false;
  for (int i = 0; i < 3; i++) {
    int16_t value = (int16_t)(Wire.read() | (Wire.read() << 8));
    g[i] = value / 16384.0f;   // +-2 g in 16 bits (the low 4 are 0)
  }
  return true;
}

// The board's axes turned into the picture's (Swap / Flip in the page). z keeps
// the three axes a real turn of the board, so it flips with an odd number of swaps / flips.
static void boardToPicture(const float* board, float* picture) {
  float x = panelSettings.motionSwapXY ? board[1] : board[0];
  float y = panelSettings.motionSwapXY ? board[0] : board[1];
  int handedness = 1;
  if (panelSettings.motionSwapXY) handedness = -handedness;
  if (panelSettings.motionFlipX) { x = -x; handedness = -handedness; }
  if (panelSettings.motionFlipY) { y = -y; handedness = -handedness; }
  picture[0] = x;
  picture[1] = y;
  picture[2] = handedness * board[2];
}

static void normalize(float* v) {
  float length = sqrtf(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
  if (length < 0.01f) { v[0] = v[1] = 0; v[2] = 1; return; }
  for (int i = 0; i < 3; i++) v[i] /= length;
}

// loop(): the buttons, every pass (cheap: two pin reads)
void updateButtons() {
  if (!buttonsStarted) {
    for (uint8_t pin : BUTTON_PINS) pinMode(pin, INPUT_PULLUP);
    buttonsStarted = true;
  }
  unsigned long now = millis();
  for (int i = 0; i < 2; i++) {
    bool raw = digitalRead(BUTTON_PINS[i]) == LOW;
    if (raw != buttonRaw[i]) { buttonRaw[i] = raw; buttonChangedAtMs[i] = now; }
    if (raw == buttonDown[i] || now - buttonChangedAtMs[i] < BUTTON_SETTLE_MS) continue;
    buttonDown[i] = raw;
    if (raw) {
      buttonLastPressed = i;
      if (buttonPresses < 4) buttonPresses++;
      if (i == 0 && pixelImageIsShown()) {   // Pixels: UP switches Motion (the pen) on / off
        panelSettings.motionEnabled = !panelSettings.motionEnabled;
        if (panelSettings.motionEnabled) { levelWanted = true; mouseCentered = false; }
        Serial.printf("[MOTION] UP: motion %s (pixels pen)\n", panelSettings.motionEnabled ? "on" : "off");
      }
    }
    else if (buttonReleases < 4) buttonReleases++;
  }
}

bool motionIsOn() { return panelSettings.motionEnabled && motionAddress && motionHasValue; }
// Pixels: the mouse is the pen, always moved by the tilt while Motion is on
static bool penMode() { return pixelImageIsShown(); }
bool motionMouseIsOn() { return motionIsOn() && (penMode()); }

// Page: "Level here" - the board's position now is where the mouse rests.
void levelMotionHere() {
  levelWanted = true;
  if (panelSettings.motionMouseMode == 1) mouseCentered = false;
}

// The mouse from the tilt since Level. tilt = level x up now: its length is
// the sine of the tilt angle, its direction the axis the board was turned
// around. Lying flat, turning around y moves x; standing up, turning in the
// panels' own plane (like a steering wheel) moves x; both, turning around x, move y.
static void moveMouse(float seconds) {
  float width = MATRIX_WIDTH, height = displayPixelHeight();
  if (height <= 0) return;
  if (!mouseCentered) { mouseAt[0] = width / 2; mouseAt[1] = height / 2; mouseCentered = true; }
  float up[3] = {motionSmooth[0], motionSmooth[1], motionSmooth[2]};
  normalize(up);
  float tilt[3] = {levelUp[1] * up[2] - levelUp[2] * up[1],
                   levelUp[2] * up[0] - levelUp[0] * up[2],
                   levelUp[0] * up[1] - levelUp[1] * up[0]};
  float towardX = -(tilt[1] + tilt[2]), towardY = tilt[0];
  float sensitivity = panelSettings.motionSensitivity;
  if (panelSettings.motionMouseMode == 1) {
    // points: at sensitivity 50 a tilt of about 24 degrees reaches the edge
    float reach = sensitivity / 20.0f;
    mouseAt[0] = width / 2 + towardX * reach * width / 2;
    mouseAt[1] = height / 2 + towardY * reach * height / 2;
  } else {
    // moves: a little dead zone so it rests when held still; 30 degrees at 50 = 75 pixels a second
    const float DEAD = 0.03f;
    float length = sqrtf(towardX * towardX + towardY * towardY);
    if (length > DEAD) {
      float speed = sensitivity * 3.0f * (length - DEAD) / length;
      mouseAt[0] += towardX * speed * seconds;
      mouseAt[1] += towardY * speed * seconds;
    }
  }
  mouseAt[0] = constrain(mouseAt[0], 0.0f, width - 1);
  mouseAt[1] = constrain(mouseAt[1], 0.0f, height - 1);
}

// loop(): reads the sensor 100 times a second while Motion is on.
void updateMotion() {
  if (!panelSettings.motionEnabled) { motionHasValue = false; return; }
  unsigned long now = millis();
  if (!motionAddress) {
    if (motionLookedAtMs && now - motionLookedAtMs < MOTION_RETRY_MS) return;
    motionLookedAtMs = now;
    if (!startMotionSensor()) return;
    motionHasValue = false;
    motionReadAtMs = now;
  }
  if (now - motionReadAtMs < MOTION_READ_MS) return;
  float seconds = min((now - motionReadAtMs) / 1000.0f, 0.1f);
  motionReadAtMs = now;

  float board[3], picture[3];
  if (!readMotionSensor(board)) {
    if (++motionFailedReads > 20) { motionAddress = 0; motionHasValue = false; Serial.println("[MOTION] sensor lost"); }
    return;
  }
  motionFailedReads = 0;
  boardToPicture(board, picture);
  for (int i = 0; i < 3; i++) {
    motionNow[i] = picture[i] * STANDARD_GRAVITY;
    motionSmooth[i] = motionHasValue ? motionSmooth[i] + (picture[i] - motionSmooth[i]) * 0.25f : picture[i];
  }
  motionHasValue = true;
  if (levelWanted) {
    for (int i = 0; i < 3; i++) levelUp[i] = motionSmooth[i];
    normalize(levelUp);
    levelWanted = false;
  }
  if (penMode()) moveMouse(seconds);
}

// The cursor dot: the pixel under the mouse inverted, on the panels only
// (the drawing itself does not see it).
void drawMotionCursor(uint16_t* buffer, int height) {
  cursorShownAt[0] = cursorShownAt[1] = -1;
  if (!buffer || !penMode() || !motionMouseIsOn()) return;
  int x = (int)(mouseAt[0] + 0.5f), y = (int)(mouseAt[1] + 0.5f);
  if (x < 0 || x >= MATRIX_WIDTH || y < 0 || y >= height) return;
  buffer[y * MATRIX_WIDTH + x] ^= 0xFFFF;
  cursorShownAt[0] = x;
  cursorShownAt[1] = y;
}

// A still picture shows the pen moving too.
bool motionCursorMoved() {
  bool wanted = penMode() && motionMouseIsOn();
  if (!wanted) return cursorShownAt[0] >= 0;   // switched off: the dot goes away
  return (int)(mouseAt[0] + 0.5f) != cursorShownAt[0] || (int)(mouseAt[1] + 0.5f) != cursorShownAt[1];
}

// GET /motion (the page while the Motion section is open) and /state
void motionStatusToJson(JsonObject out) {
  out["buttonUp"] = buttonDown[0];
  out["buttonDown"] = buttonDown[1];
  out["enabled"] = panelSettings.motionEnabled;
  out["found"] = motionAddress != 0;
  if (!motionIsOn()) return;
  JsonArray acceleration = out["acceleration"].to<JsonArray>();
  for (int i = 0; i < 3; i++) acceleration.add(roundf(motionNow[i] * 10) / 10);
  float rotation[2] = {atan2f(-motionNow[1], motionNow[2]),
                       atan2f(-motionNow[0], sqrtf(motionNow[1] * motionNow[1] + motionNow[2] * motionNow[2]))};
  out["tiltX"] = roundf(rotation[0] * 180 / M_PI);
  out["tiltY"] = roundf(rotation[1] * 180 / M_PI);
  if (penMode()) {
    out["penX"] = roundf(mouseAt[0] * 10) / 10;
    out["penY"] = roundf(mouseAt[1] * 10) / 10;
  }
}
