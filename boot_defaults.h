// Boot screen defaults: the timing of the star and the outro, and the boot colors.
// tools/boot_admin.py tunes these live on a board (POST /boot/tune, not saved on
// the board) and "bake" writes the tuned values back into this file; flash.py
// reads the color names and BOOT_MIXED_PERCENT from here. Editable by hand too:
// keep one X(...) per line, the tool replaces only the default (second value).
#pragma once

//   X(key,            default, min,   max)
#define BOOT_TUNE_FIELDS(X) \
  X(brightness,        100,     1,     100)   /* % while the boot screen is up */ \
  X(textIntro,         3,       0,     4)     /* the name + status slide in: 0 no, 1 from the left, 2 right, 3 top, 4 bottom */ \
  X(textIntroMs,       2000,    0,     5000)  /* ms the text takes to slide in */ \
  X(textIntroDelayMs,  0,       0,     5000)  /* ms after the boot screen appears */ \
  X(starIntro,         4,       0,     4)     /* the star slides in: 0 no, 1 from the left, 2 right, 3 top, 4 bottom */ \
  X(starIntroMs,       2200,    0,     5000)  /* ms the star takes to slide in */ \
  X(starIntroDelayMs,  400,     0,     5000)  /* ms after the boot screen appears */ \
  X(starFrameMs,       40,      20,    500)   /* ms between twinkles (flash, tips, glitter); frames are 60 fps */ \
  X(pulseSpeed,        0.9,     0,     10)    /* rad/s: the rays grow and shrink */ \
  X(glintEvery,        15,      0,     50)    /* a flash 1 in N twinkles, 0 = never */ \
  X(starRays,          0,       0,     12)    /* 0 = random 4, 6 or 8 */ \
  X(starSize,          0,       0,     24)    /* longest ray in px, 0 = random 4 - 12 */ \
  X(starSparkles,      -1,      -1,    16)    /* glitter pixels, -1 = random 0 - 16 */ \
  X(starSpinRandom,    1,       0,     1)     /* 1 = random spin, 0 = starSpin */ \
  X(starSpin,          0.25,    -2,    2)     /* rad/s when not random */ \
  X(starOffsetX,       0,       -32,   32)    /* px from the middle of the lower panel, + = right */ \
  X(starOffsetY,       -3,      -32,   32)    /* px, - = up (towards the middle of both panels) */ \
  X(moveMs,            1400,    0,     10000) /* outro: the star moves up and grows */ \
  X(holdMs,            600,     0,     5000)  /* outro: twinkle before the fade */ \
  X(fadeMs,            1000,    50,    10000) /* outro: fade out */ \
  X(moveSpin,          3,       0,     10)    /* rad/s added halfway through the move */ \
  X(spinPauseMs,       0,       0,     5000)  /* ms at the own speed after the move */ \
  X(spinAtFade,        4,       0,     30)    /* rad/s added when the fade starts */ \
  X(spinEnd,           8,       0,     30)    /* rad/s added at the end of the fade */ \
  X(fadeGamma,         2.5,     0.5,   5)     /* light = (1 - fade) ^ gamma */ \
  X(dimFloor,          2,       1,     32)    /* lowest hardware step of 256, dither below */ \
  X(outroBrightness,   100,     1,     100)   /* % at the end of the move */ \
  X(starGrow,          150,     0,     200)   /* % the star grows during the move */ \
  X(waitingOn,         1,       0,     1)     /* after the outro: "waiting for pixels" pulses on the top panel until a picture arrives */ \
  X(waitingDelayMs,    500,     0,     10000) /* ms black after the outro before it fades in */ \
  X(waitingFadeInMs,   1500,    0,     10000) /* ms it takes to fade in (to waitingMax) */ \
  X(waitingPulseMs,    3000,    0,     20000) /* ms of one pulse (max - min - max), 0 = steady */ \
  X(waitingMin,        4,       0,     100)   /* % brightness at the dim end of the pulse */ \
  X(waitingMax,        30,      1,     100)   /* % brightness at the bright end */

// The boot colors: X(name, r, g, b), up to BOOT_PALETTE_MAX. Names: a-z, 0-9
// and "-" (a web color name, or r-g-b like 255-51-102), at most 23, not "mixed". A board's color is one of these or "mixed"
// (every pixel one of them); BOOT_MIXED_PERCENT of the boards get "mixed".
#define BOOT_PALETTE_DEFAULTS(X) \
  X("white", 255, 255, 255) \
  X("blue", 0, 0, 255) \
  X("forest", 34, 139, 34) \
  X("red", 255, 0, 0) \
  X("gold", 255, 215, 0) \
  X("hotpink", 255, 105, 180)

#define BOOT_MIXED_PERCENT 20
#define BOOT_PALETTE_MAX 12
