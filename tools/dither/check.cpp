#include "dither.ino"
#include <stdio.h>
#include <map>
unsigned long fakeMs = 0;
VisualSettings visualSettings; PanelSettings panelSettings;
static uint8_t rgb[64*64*3]; static uint16_t out[64*64];
static void run(int bits, int bright, int gamma, int mode=0, int pal=0) {
  panelSettings.ditherEnabled=1; panelSettings.blackFloor=0; panelSettings.ditherPattern=DITHER_BAYER_8; panelSettings.ditherAmount=100;
  panelSettings.ditherMode=mode; panelSettings.grayscalePalette=pal;
  panelSettings.ditherBits=bits; visualSettings.ditherBits=6; panelSettings.gammaMode=gamma;
  updateDitherFrame();
  ditherPicture(rgb, 64, 64, out, 1, bright*100);
  std::map<int,int> g; for (int i=0;i<64*64;i++) g[(out[i]>>5)&63]++;
  printf("bits %d bright %d gamma %d mode %d pal %d  green:", bits, bright, gamma, mode, pal);
  for (auto& kv : g) printf(" %d/63=%.1f%%", kv.first, kv.second*100.0/4096); printf("\n");
}
int main(){
  setupDitherSteps(6);
  for (int i=0;i<64*64*3;i++) rgb[i]=255;
  run(1,50,0); run(1,20,0); run(2,50,0); run(6,50,0); run(1,100,0); run(1,50,1); run(1,50,0,1,0); run(1,50,0,1,1);
  for (int i=0;i<64*64*3;i++) rgb[i]=128;
  run(6,100,0); run(6,100,1); run(6,100,2);
  // black floor: a dark gray (10) through CIE without dither goes black, with the floor it is step 1
  for (int i=0;i<64*64*3;i++) rgb[i]=10;
  for (int f=0; f<2; f++) for (int e=0; e<2; e++) for (int b : {6, 3}) {
    panelSettings.blackFloor=f; panelSettings.ditherEnabled=e; panelSettings.ditherBits=b; panelSettings.gammaMode=GAMMA_CIE1931;
    updateDitherFrame(); ditherPicture(rgb, 64, 64, out, 1, 10000);
    std::map<int,int> g; for (int i=0;i<64*64;i++) g[(out[i]>>5)&63]++;
    printf("floor %d dither %d bits %d gray 10 CIE  green:", f, e, b);
    for (auto& kv : g) printf(" %d/63=%.1f%%", kv.first, kv.second*100.0/4096); printf("\n");
  }
  panelSettings.blackFloor=0;
}
