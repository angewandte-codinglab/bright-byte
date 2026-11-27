# Moving a project to the S3 short-bitplane Protomatter

A guide for agents (and people) working on projects that drive HUB75 LED panels
with **Adafruit_Protomatter on an ESP32-S3** (Adafruit Matrix Portal S3 or similar),
under Arduino. It explains what changed, how to switch a project over, and what to
check afterwards.

## Where the code is

- Repo: `/Users/jns/Developer/others/Adafruit_Protomatter`
- Branch: **`s3-short-bitplanes`** (local only, not pushed, not upstream)
- Changes: `src/core.c` (new row handler under `_PM_SHORT_PLANES`),
  `src/arch/esp32-s3.h` (DMA start/wait split, cycle-count timing)
- Test sketch: `examples/refresh_test/refresh_test.ino`

Before using it, check the repo is on that branch:
`git -C /Users/jns/Developer/others/Adafruit_Protomatter branch --show-current`.
If someone checks out `master`, every project built against this folder quietly
falls back to the old timing.

## The old problem

On the S3, the old code could not show a bitplane for less time than it takes to
send one row of data to the panels. Every extra bit of depth therefore doubled the
time per row, and long chains refreshed too slowly. The result was flicker and
visible interference that went away when the bit depth was lowered.

- Old refresh rate ≈ 40,000,000 / ((200 + 2.25 × width) × (2^depth − 1) × rows/2),
  capped at 250 Hz. "width" is the whole chain in pixels.
- The usual workaround in projects was **lowering the bit depth** (the second
  constructor argument, e.g. 4 instead of 6). That workaround is no longer needed.

## What changed

Only for **Arduino with esp32 core 3.x (ESP-IDF 5+) on the ESP32-S3**:

- Bitplanes shorter than one data transfer are shown *while* the next one is being
  sent, and switched off after exactly their time, measured with the CPU's cycle
  counter. The next plane is latched in the same interrupt.
- Longer bitplanes still use the timer. It fires 3 µs early and the code waits for
  the exact end, so interrupt delays don't make any plane run long.
- Bitplane 0 now gets its time from the 250 Hz refresh cap (1 µs minimum),
  not from the transfer time.

Unchanged: the API, the memory use, other boards (M4, ESP32, S2, RP2040…) and
CircuitPython. Sketches need no code change.

## Measured results (Matrix Portal S3, 3 × 64×32 chained = 192×32, 6 bits)

| | Refresh | `loop()` runs/s (free CPU) | Panels |
|---|---|---|---|
| Old timing | 54 Hz | ~140,000 | interference, flicker |
| New timing | 196 Hz | ~85,000 | clean, faint banding only on a phone camera |

**The cost is CPU time:** about 40% less time for `loop()` in this setup, because
the faster refresh sends far more data per second and the short planes are timed
inside the interrupt. Smaller setups (one panel, fewer bits) cost less.

Protest Panel (Matrix Portal S3, 1 × 64×32, 6 bits, WiFi station + web UI
open, presets switched by hand): 200–201 Hz, no reset over the soak, internal
RAM steady, the panel looked good to the user (dim colours not checked separately)
(November 2026).

## How to switch a project

1. **Find the Protomatter setup.** Search the project for `Adafruit_Protomatter`.
   The constructor is
   `Adafruit_Protomatter matrix(width, bitDepth, 1, rgbPins, nAddr, addrPins, clk, lat, oe, doubleBuffer)`.
   Note the chain width, the bit depth and whether there's a comment saying the
   depth was lowered because of flicker or interference.
2. **Build against the repo instead of the installed library.** The Arduino IDE
   uses `~/Documents/Arduino/libraries/Adafruit_Protomatter` (an older v1.7.1),
   which does **not** have this change. Pick one:
   - **arduino-cli, per project (preferred, nothing global changes):** add
     `--library /Users/jns/Developer/others/Adafruit_Protomatter` to
     `arduino-cli compile`. Board: `esp32:esp32:adafruit_matrixportal_esp32s3`.
   - **PlatformIO:** in `platformio.ini`,
     `lib_deps = symlink:///Users/jns/Developer/others/Adafruit_Protomatter`
     (remove any registry `adafruit/Adafruit Protomatter` entry). **Also switch
     the platform to Arduino core 3**: PlatformIO's `espressif32@6.x` is core 2.x
     (ESP-IDF 4.4), where the new timing is silently *not* compiled in. Use
     pioarduino: `platform = https://github.com/pioarduino/platform-espressif32/releases/download/55.03.311/platform-espressif32.zip`
     (Protest Panel). Core 3 changes some APIs, see Pitfalls (MAC address).
   - **Arduino IDE (affects every sketch):** replace the installed library folder
     with a symlink to the repo. **Ask the user before doing this**, and move the
     old folder out of `libraries/` rather than deleting it (Arduino complains about
     duplicate libraries if both are in there). The Library Manager may later offer an
     "update" that would overwrite the symlink; don't accept it.
3. **Restore the bit depth** only where it was lowered as a workaround, and only
   if the user agrees (usually back to 6). Don't change projects the user asked
   to leave alone.
4. **Check the CPU budget.** Projects that render every frame (animations,
   interpreters, GIF playback, double buffering) now get less CPU time for `loop()`.
   The display's CPU cost grows with (number of bitplanes × refresh rate × chain
   width). **Lowering the bit depth does not help**: the refresh rate then rises
   toward the 250 Hz cap and the cost stays about the same. If the animation's
   frame rate drops too much:
   - Lower `_PM_MAX_REFRESH_HZ` in `src/core.c` (250 by default). The cost falls
     roughly in proportion to the refresh rate; 120 Hz still looks steady to the
     eye (estimate, not measured on a board). That edits the
     shared repo and affects every project, so ask the user first.
   - Turn the new timing off for that project (see below).
5. **Measure on the board.** Flash `examples/refresh_test` with the project's
   `WIDTH`, `HEIGHT` and `BIT_DEPTH` set in it, then read the serial monitor at
   115200. Or add the same frame counter to the project.
   - Expect roughly 200–250 Hz and a steady value.
   - Ask the user to look at the panels: no interference, and smooth steps in
     the dark strip at the bottom of the test image.

## Hardware brightness (`setBrightness`)

With the new timing, `matrix.setBrightness(0..255)` dims the panel in hardware:
every bitplane's LED on time (OE) is scaled by `(b + 1) / 256`, and the time
taken off is added as one dark pause per row after the last plane. The refresh
rate stays (Protest Panel: 200 Hz at full, ~224 Hz dimmed), and **no colour
steps are lost**, unlike scaling the colours down. 255 (the default) runs
exactly the undimmed code path. It does nothing with the old timing or on
other chips.

- Use it as a "master" brightness and keep colour scaling (with dither) for
  content brightness: content at 40 % + master at 100 % gives dithered output
  at full LED power; master at 40 % gives the full picture, physically dimmer.
- At low values the shortest planes become very short pulses (plane 0 at 1 µs
  × 10 % = 100 ns). HUB75 drivers have a minimum OE pulse, so the darkest
  shades get less exact when strongly dimmed in hardware.
- Cheap to call every frame only if you skip unchanged values (it's a plain
  variable write, but keep it out of tight loops anyway).

## Turning the new timing off (for comparison or one project)

Compile with `PROTOMATTER_NO_SHORT_PLANES` defined, for C *and* C++:

```
arduino-cli compile -b esp32:esp32:adafruit_matrixportal_esp32s3 \
  --library /Users/jns/Developer/others/Adafruit_Protomatter \
  --build-property "compiler.c.extra_flags=-DPROTOMATTER_NO_SHORT_PLANES" \
  --build-property "compiler.cpp.extra_flags=-DPROTOMATTER_NO_SHORT_PLANES" \
  <sketch>
```

PlatformIO: `build_flags = -DPROTOMATTER_NO_SHORT_PLANES`. A `#define` in the
sketch does **not** work, because the library is compiled separately.

## Pitfalls

- **`getFrameCount()` resets the counter to zero on every call.** Use the value
  directly as "frames since the last call"; don't subtract the previous reading.
  Subtracting it gives 0, 1 or 4294966.
- **Very dim colours:** the shortest light pulse is now 1–4 µs. If the darkest
  shades flicker, look uneven or ghost on a particular panel type, raise
  `_PM_minMinPeriod` in `src/arch/esp32-s3.h` (40 ticks = 1 µs).
- **Flash writes:** as before, the display interrupt can't run while flash is
  being written (Preferences, LittleFS, OTA). The panel may flash briefly then.
  This is not new and not caused by the change.
- Arduino esp32 core 2.x (ESP-IDF 4.4) and CircuitPython still use the old
  timing.
- **Test with WiFi on.** `refresh_test` doesn't start WiFi. An earlier version
  of this branch armed the Arduino timer as auto-reload. When WiFi start-up
  delayed the interrupt, the alarm fired a second time, and the stale interrupt
  entered the row handler ~100 µs early. The handler then spun until the plane
  end, over and over, and the interrupt watchdog reset the board (reboot loop,
  reset reason 5). It only happened with short planes in use (e.g. 6 bits at
  128 px; at 4 bits and 128 px no plane is short, so the bug never showed).
  Fixed by one-shot alarms in `src/arch/esp32-common.h` (found in Protest
  Panel: 2 × 64×32, 6 bits, WiFi access point).
- **Arduino core 3: `WiFi.macAddress()` returns 00:00:00:00:00:00 until WiFi
  has started.** Names built from the MAC (hostname, access point name) all end
  in -0000 then. Read it from the efuse instead:
  `#include <esp_mac.h>` and `esp_read_mac(mac, ESP_MAC_WIFI_STA)`.
- **Is the new timing really in use?** Check for the symbol
  `_PM_oeOffPending` in the firmware (`nm firmware.elf`), and compare the
  refresh rate with the old formula at the project's width and depth. At
  small widths and low depths both timings give similar rates.
