// Pixel fonts for the boot screen. index: from pixelFontIndex() (1 ... ; 0 = default / builtin, -1 = unknown);
// length -1 = up to the end of text. top: the top of the line; plot() is called for every lit pixel.
#pragma once
int pixelFontIndex(const char* name);
int pixelFontLineHeight(int index);
int pixelFontTextWidth(int index, const char* text, int length = -1);
void pixelFontDraw(int index, const char* text, int length, int x, int top, void (*plot)(int x, int y));
