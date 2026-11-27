#!/bin/zsh
# Desktop check of dither.ino (no board needed).
#   hash.cpp : one hash over the panel words of every mode / pattern / amount / bit depth / brightness,
#              gamma off and content depth off. Must stay d7c120299a4cd5e4 (the output before gamma and
#              the content bit depth reducer were added, Nov 2026).
#   check.cpp: LED shares for the content bit depth reducer and gamma (see the esp32-rendering skill table).
H=${0:A:h}; P=${H:h:h}; O=${TMPDIR:-/tmp}
clang++ -std=c++17 -O1 -g -fsanitize=address,undefined -I"$H/fake" -I"$P" -include "$H/fake/Arduino.h" "$H/hash.cpp" -o "$O/dither_hash" && "$O/dither_hash"
clang++ -std=c++17 -O1 -g -fsanitize=address,undefined -I"$H/fake" -I"$P" -include "$H/fake/Arduino.h" "$H/check.cpp" -o "$O/dither_check" && "$O/dither_check"
