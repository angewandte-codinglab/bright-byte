#include "dither.ino"
#include <stdio.h>
#include <vector>
unsigned long fakeMs = 0;
VisualSettings visualSettings; PanelSettings panelSettings;
static uint64_t H = 1469598103934665603ull;
static void mix(uint32_t v){ H ^= v; H *= 1099511628211ull; }
static const int W = 64, HT = 64;
static uint8_t rgb[W*HT*3];
static uint16_t out[W*HT];
static void present() {
#if 1
  ditherPicture(rgb, W, HT, out, 1, (uint32_t)visualSettings.brightness*panelSettings.panelBrightness);
#else
  static DitherChannel rb[256], g[256]; static LegacyGray lg[256];
  uint32_t b = combinedBrightness();
  bool legacy = ditherIsGrayscale() && panelSettings.grayscalePalette == GRAYSCALE_PALETTE_LEGACY;
  buildDitherTables(b, rb, g); if (legacy) buildLegacyGrayTable(b, lg);
  uint16_t* buf = out;
  for (int y=0;y<HT;y++){ const uint8_t* c = rgb + y*W*3; for(int x=0;x<W;x++,c+=3){
    if (legacy) *buf++ = ditheredWord(lg[grayOf(c[0],c[1],c[2])],x,y);
    else if (ditherIsGrayscale()){ uint8_t gr=grayOf(c[0],c[1],c[2]); *buf++ = ditheredPixel(rb[gr],g[gr],rb[gr],x,y);}
    else *buf++ = ditheredPixel(rb[c[0]],g[c[1]],rb[c[2]],x,y);
  }}
#endif
}
int main(int argc, char** argv){
  // picture: every value in each channel + random mix
  uint32_t r = 12345;
  for (int i=0;i<W*HT*3;i++){ r = r*1664525u+1013904223u; rgb[i] = (i < 256*3) ? (i/3) : (r>>24); }
  for (int depth=1; depth<=6; depth++){
    setupDitherSteps(depth);
    for (int en=0; en<2; en++) for (int mode=0; mode<2; mode++) for (int pal=0; pal<2; pal++)
    for (int pat=0; pat<7; pat++) for (int amt : {0, 37, 100}) for (int vb : {0, 1, 13, 50, 99, 100}) for (int pb : {0, 30, 70, 100}) {
      panelSettings.ditherEnabled=en; panelSettings.gammaMode=GAMMA_OFF; panelSettings.blackFloor=0; panelSettings.ditherMode=mode; panelSettings.grayscalePalette=pal;
      panelSettings.ditherPattern=pat; panelSettings.ditherAmount=amt;
      visualSettings.brightness=vb; panelSettings.panelBrightness=pb;

      updateDitherFrame();
      present();
      for (int i=0;i<W*HT;i++) mix(out[i]);
      DitherColor c = ditherColorFor(200, 17, 90, (uint32_t)vb*pb);
      mix(ditheredPixel(c, 3, 5));
    }
  }
  printf("%016llx\n", (unsigned long long)H);
}
