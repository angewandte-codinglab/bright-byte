#pragma once
#include <stdint.h>
#include <math.h>
#include <string>
#include <algorithm>
using std::min; using std::max;
#define PI 3.14159265358979f
struct String { std::string s; String(const char* c=""):s(c){} };
extern unsigned long fakeMs;
static inline unsigned long millis(){ return fakeMs; }
#define constrain(a,l,h) ((a)<(l)?(l):((a)>(h)?(h):(a)))
