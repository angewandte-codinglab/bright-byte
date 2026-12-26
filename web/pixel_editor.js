/* ---------------- Pixels: the pixel editor, the second app of the page ----------------

   A small pixel editor for the panels (64 x 32 per panel): layers like in a
   photo editor (visibility, opacity), brushes that make sense at
   this size, fill, select / cut / paste, move, rotate, distort, eraser.

   Everything is drawn here in the browser. After every change the layers are
   put together (over black: an LED that is off) and the part that changed goes
   to the board, which shows it on the panels
   (pixel_image.ino): over the live stream (one open WebSocket, port 81, raw
   frames up to ~30 a second, only the changed pixels when that is smaller;
   pixel_stream.cpp) or, while that is not open, as POST /image (a rectangle,
   RGB as base64).

   The drawing is kept in this browser (localStorage) by itself; Save puts it
   on the board (/drawing/save), so every browser can open it.

   Layers are kept bottom to top. Undo keeps the layers as they were: a layer's
   pixel array is never changed after a snapshot holds it (copy first, see
   editLayer()), so a snapshot only costs the arrays that really changed.
---------------------------------------------------------------------------- */

const PixelEditor = (() => {
  const STORAGE_KEY = 'brightBytePixels';
  const MAX_LAYERS = 16;
  const MAX_UNDO = 80;
  const MAX_SIZE = 16;
  const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

  // a palette that suits LEDs: strong colors, a few grays (LEDs have no dark gray
  // to speak of at low bit depths, so the darks are kept few)
  const BASE_PALETTE = ['#000000', '#ffffff', '#7f7f7f', '#3a3a3a', '#ff0000', '#ff6a00', '#ffc400', '#fff200',
    '#7dff00', '#00ff3c', '#00ffc8', '#00b4ff', '#0040ff', '#6a00ff', '#d400ff', '#ff0088',
    '#ff7f7f', '#ffd0a0', '#a0ffb0', '#a0d8ff', '#7f0000', '#7f3a00', '#005a20', '#00287f'];

  // icon: 9 x 9 pixels, '#' = lit (drawn as an SVG in the text color)
  const TOOLS = [
    { id: 'pencil', key: 'b', name: 'Pencil', hint: 'Pencil: hard pixels',
      icon: '......##.|.....#..#|....#..#.|...#..#..|..#..#...|.#..#....|.##.#....|.###.....|.........' },
    { id: 'spray', key: 'a', name: 'Spray', hint: 'Spray: random pixels around the brush, denser in the middle',
      icon: '....#....|.#....#..|...#..#..|#..#.#..#|..#.#.#..|.#..#..#.|...#.#...|.#....#..|....#....' },
    { id: 'line', key: 'l', name: 'Line', hint: 'Line (Shift: 45 degree steps)',
      icon: '........#|.......#.|......#..|.....#...|....#....|...#.....|..#......|.#.......|#........' },
    { id: 'rect', key: 'r', name: 'Rectangle', hint: 'Rectangle (Shift: square)',
      icon: '.........|#########|#.......#|#.......#|#.......#|#.......#|#.......#|#########|.........' },
    { id: 'ellipse', key: 'o', name: 'Ellipse', hint: 'Ellipse (Shift: circle)',
      icon: '...###...|.##...##.|.#.....#.|#.......#|#.......#|#.......#|.#.....#.|.##...##.|...###...' },
    { id: 'text', key: 'k', name: 'Text', hint: 'Text: click where it goes, type in the box; the pixel fonts',
      icon: '#########|#...#...#|....#....|....#....|....#....|....#....|....#....|....#....|...###...' },
    { id: 'select', key: 'm', name: 'Select / cut', hint: 'Select a rectangle: cut, copy, paste, clear',
      icon: '##.#.#.##|#.......#|.........|#.......#|.........|#.......#|.........|#.......#|##.#.#.##' },
    { id: 'move', key: 'v', name: 'Move', hint: 'Move the selection, or the whole layer',
      icon: '....#....|...###...|....#....|.#..#..#.|#########|.#..#..#.|....#....|...###...|....#....' },
    { id: 'rotate', key: 't', name: 'Rotate', hint: 'Rotate: drag a rectangle, then drag to turn it (Shift: 15 degree steps)',
      icon: '..#####..|.#.....#.|#.......#|#.....###|#......#.|#........|#.......#|.#.....#.|..#####..' },
    { id: 'scale', key: 's', name: 'Scale', hint: 'Scale: drag a rectangle, then drag to make it bigger or smaller (Shift: keep the proportions)',
      icon: '#####....|#...#....|#...#....|#...#....|#####.#.#|.........|....#...#|.........|....#.#.#' },
    { id: 'distort', key: 'w', name: 'Distort', hint: 'Distort: push, twirl, bulge, pinch, scatter',
      icon: '#########|........#|.######.#|.#....#.#|.#.##.#.#|.#.#..#.#|.#.####.#|.#......#|.########' },
    { id: 'eraser', key: 'e', name: 'Eraser', hint: 'Eraser: empty (black) pixels',
      icon: '.........|.........|#########|#...#####|#...#####|#...#####|#########|.........|.#.#.#.#.' },
    { id: 'picker', inColorBox: true, key: 'i', name: 'Pick color', hint: 'Pick a color from the picture',
      icon: '......##.|.....####|....#####|.....##..|....#.#..|...#.....|..#......|.#.......|#........' },
  ];

  function iconSvg(rows) {
    let rects = '';
    rows.split('|').forEach((row, y) => {
      for (let x = 0; x < row.length; x++) if (row[x] === '#') rects += '<rect x="' + x + '" y="' + y + '" width="1" height="1"/>';
    });
    return '<svg viewBox="0 0 9 9" width="18" height="18" shape-rendering="crispEdges" fill="currentColor" aria-hidden="true">' + rects + '</svg>';
  }

  // the options each tool shows, and their values (kept in this browser)
  // size: the size of the tool in use; each tool keeps its own in sizes
  const opts = {
    size: 1, sizes: { pencil: 1, line: 1 }, radius: 5, shape: 'square', flow: 4, filled: false, 
    lastSeconds: 20, lastRemove: 'back',
    textValue: 'Hello', textFont: '5x7', textScale: 1, textSpacing: 0, textAlign: 'left',
    gradType: 'linear', gradTo: 'back', gradSteps: 1, gradDither: true, strength: 50, distortMode: 'push', wrap: true, rotateSmooth: false,
    // Playback (saved before it existed: these defaults)
    playSpeed: 4, playRealtime: true, playLoop: false, playDirection: 'forward', playGlow: 0,
    playAuto: false,   // the board plays the drawing's steps by itself on startup (saved with the drawing)
    // Paint of fill / line / spray / text: 'solid' or 'gradient' (from the front color, with the gradient settings)
    paints: { line: 'solid', spray: 'solid', text: 'solid' },
    // Vary: solid colors a little lighter / darker, more / less saturated per pixel
    // (+- this many percent of saturation and brightness), per tool; 0 = off
    jitters: { pencil: 0, spray: 0, line: 0, rect: 0, ellipse: 0, text: 0 },
    // spray: its own radius (up to the size of the picture), the size of its particles (random: 1 ... particle)
    sprayRadius: 5, particle: 1, particleRandom: false,
    penDraws: true,   // the motion pen: DOWN on the board draws
  };
  const TOOL_OPTIONS = {
    pencil: ['size', 'shape', 'jitter'],
    spray: ['sprayRadius', 'flow', 'particle', 'particleRandom', 'paint', 'jitter'],
    line: ['size', 'shape', 'paint', 'jitter'],
    rect: ['size', 'filled', 'jitter'],
    ellipse: ['size', 'filled', 'jitter'],
    text: ['textFont', 'textScale', 'textSpacing', 'textAlign', 'paint', 'jitter', 'textActions'],
    select: ['selectActions'],
    move: ['wrap', 'moveNote'],
    rotate: ['rotateActions', 'rotateSmooth', 'wrap'],
    scale: ['scaleActions', 'rotateSmooth'],
    distort: ['distortMode', 'radius', 'strength'],
    eraser: ['size', 'shape'],
    picker: ['pickerNote'],
  };

  /* ---------------- the drawing ---------------- */
  let W = 64, H = 64;
  let layers = [];            // bottom to top: { id, name, visible, opacity 0-100, data, texts }
  let active = 0;             // index into layers
  let nextLayerId = 1;
  let selection = null;       // { x, y, w, h } or null
  let floating = null;        // lifted pixels while moving / rotating, see makeFloating()
  let clipboard = null;       // { pix, x, y, w, h }
  let tool = 'pencil';
  let front = [255, 255, 255], back = [0, 0, 0];
  let recentColors = [];
  const undoStack = [], redoStack = [];
  let pushCount = 0;   // pushUndo calls so far (a stroke knows whether it began a step)
  let fileName = null, fileOnBoard = false, savedText = '';
  let boardDrawings = [];

  let rgb = new Uint8ClampedArray(W * H * 3);   // the layers put together, what the panels show
  let compositeStale = true;

  /* ---------------- small helpers ---------------- */
  const $ = id => document.getElementById(id);
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const hex2 = n => n.toString(16).padStart(2, '0');
  const toHex = c => '#' + hex2(c[0]) + hex2(c[1]) + hex2(c[2]);
  function fromHex(text) {
    const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(String(text || '').trim());
    if (!m) return null;
    let h = m[1];
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const newData = () => new Uint8ClampedArray(W * H * 4);
  const activeLayer = () => layers[active];

  function makeLayer(name, data) {
    // texts: the texts written on the layer, to change them later (see textRecord())
    return { id: nextLayerId++, name, visible: true, opacity: 100, data: data || newData(), texts: [], adjust: Object.assign({}, NEUTRAL_ADJUST) };
  }

  /* ---- a layer's image settings: color adjustments, applied when the
     layers are put together (the pixels stay as drawn). on = the quick on/off box.
     A layer without them (and drawings saved before they existed): NEUTRAL_ADJUST. */
  const NEUTRAL_ADJUST = { on: true, brightness: 0, contrast: 0, saturation: 0, hue: 0, invert: false };
  const ADJUST_RANGES = { brightness: [-100, 100], contrast: [-100, 100], saturation: [-100, 100], hue: [-180, 180] };

  function adjustFromFile(a) {
    const out = Object.assign({}, NEUTRAL_ADJUST);
    if (!a || typeof a !== 'object') return out;
    for (const key in ADJUST_RANGES) {
      const v = Number(a[key]);
      if (Number.isFinite(v)) out[key] = clamp(Math.round(v), ADJUST_RANGES[key][0], ADJUST_RANGES[key][1]);
    }
    out.on = a.on !== 0 && a.on !== false;
    out.invert = a.invert === 1 || a.invert === true;
    return out;
  }

  const adjustIsNeutral = a => !a || (!a.brightness && !a.contrast && !a.saturation && !a.hue && !a.invert);
  const adjustActive = layer => layer.adjust && layer.adjust.on && !adjustIsNeutral(layer.adjust);

  // the layer's pixels with its image settings (a copy; the alpha stays)
  function adjustedData(layer) {
    if (!adjustActive(layer)) return layer.data;
    const a = layer.adjust, d = layer.data, out = new Uint8ClampedArray(d.length);
    const bright = a.brightness / 100 * 255;
    const cf = a.contrast >= 0 ? 1 + a.contrast / 100 * 3 : 1 + a.contrast / 100;   // up to 4x, down to flat gray
    const sat = 1 + a.saturation / 100;
    const hue = a.hue * Math.PI / 180, cosH = Math.cos(hue), sinH = Math.sin(hue);
    // hue: a turn around the gray axis (keeps the brightness about as it was)
    const m = a.hue ? [
      0.213 + cosH * 0.787 - sinH * 0.213, 0.715 - cosH * 0.715 - sinH * 0.715, 0.072 - cosH * 0.072 + sinH * 0.928,
      0.213 - cosH * 0.213 + sinH * 0.143, 0.715 + cosH * 0.285 + sinH * 0.140, 0.072 - cosH * 0.072 - sinH * 0.283,
      0.213 - cosH * 0.213 - sinH * 0.787, 0.715 - cosH * 0.715 + sinH * 0.715, 0.072 + cosH * 0.928 + sinH * 0.072,
    ] : null;
    for (let y = 0, i = 0; y < H; y++) {
      for (let x = 0; x < W; x++, i += 4) {
        out[i + 3] = d[i + 3];
        if (!d[i + 3]) continue;
        let r = d[i], g = d[i + 1], b = d[i + 2];
        if (a.invert) { r = 255 - r; g = 255 - g; b = 255 - b; }
        if (m) { const R = r, G = g, B = b; r = m[0] * R + m[1] * G + m[2] * B; g = m[3] * R + m[4] * G + m[5] * B; b = m[6] * R + m[7] * G + m[8] * B; }
        if (sat !== 1) { const l = 0.2126 * r + 0.7152 * g + 0.0722 * b; r = l + (r - l) * sat; g = l + (g - l) * sat; b = l + (b - l) * sat; }
        if (cf !== 1) { r = (r - 128) * cf + 128; g = (g - 128) * cf + 128; b = (b - 128) * cf + 128; }
        r += bright; g += bright; b += bright;
        out[i] = r; out[i + 1] = g; out[i + 2] = b;
      }
    }
    return out;
  }

  /* ---------------- what a step was (for Playback) ----------------
     Every undo step records the tool, the colors and the settings it was made with:
       { k: tool id or a name ('Add layer'), l: layer name, c: the color drawn with,
         f: front color, b: back color, o: { the options of the tool } }
     Strokes also record the pictures during them (snap.subs, see captureSub). */
  const COLOR_TOOLS = new Set(['pencil', 'spray', 'line', 'rect', 'ellipse', 'text']);
  function actionRecord(kind) {
    const layer = activeLayer();
    const act = { k: kind || tool, l: layer ? String(layer.name).slice(0, 40) : '' };
    if (kind) return act;
    if (COLOR_TOOLS.has(tool)) {
      act.f = front.slice(); act.b = back.slice();
      act.c = (penButton === 2 ? back : front).slice();
    }
    const o = {};
    for (const key of TOOL_OPTIONS[tool] || []) {
      if (key === 'paint') {
        o.paint = paintOf(tool);
        if (o.paint === 'gradient') for (const g of ['gradType', 'gradTo', 'gradSteps', 'gradDither']) o[g] = opts[g];
      } else if (Object.prototype.hasOwnProperty.call(opts, key)) o[key] = key === 'size' ? opts.size : opts[key];
    }
    if (BRUSH_TOOLS.has(tool) || tool === 'spray') {
      const mx = $('pxMirrorX') && $('pxMirrorX').checked, my = $('pxMirrorY') && $('pxMirrorY').checked;
      if (mx) o.mirrorX = true;
      if (my) o.mirrorY = true;
    }
    act.o = o;
    return act;
  }

  /* ---------------- undo ---------------- */
  // time: when the step after this snapshot began, end: when it last changed
  // pixels (for "last -> layer": the steps of the last seconds)
  function snapshot() {
    const now = Date.now();
    return {
      layers: layers.map(l => Object.assign({}, l)),
      active,
      selection: selection && Object.assign({}, selection),
      time: now, end: now,
    };
  }

  function restore(snap) {
    floating = null;
    layers = snap.layers.map(l => Object.assign({}, l));
    active = clamp(snap.active, 0, layers.length - 1);
    selection = snap.selection && Object.assign({}, snap.selection);
    sendAgain(0, 0, W - 1, H - 1);
    renderLayers();
  }

  // before every change: the drawing as it is now goes on the undo stack
  // kind: what the step is when it is no stroke of the tool in use ('Add layer', ...);
  // the step records what Playback shows for it (see actionRecord)
  function pushUndo(kind) {
    const snap = snapshot();
    snap.act = actionRecord(kind);
    snap.subs = [];   // pictures during the stroke (see captureSub)
    undoStack.push(snap);
    pushCount++;
    if (undoStack.length > MAX_UNDO) {
      // a step of this drawing too old for undo: Playback keeps its pictures (with the ones during the step)
      const gone = undoStack.shift();
      if (undoStack.length) undoStack[0].prevInfo = infoAfter(gone);
      if (!gone.drawingStart && !undoStack.some(snap => snap.drawingStart)) keepSteps(stepFramesOf(gone, gone.prevInfo));
    }
    redoStack.length = 0;
    updateUndoButtons();
  }

  function undo() {
    if (playback) stopPlayback();
    commitFloating();
    if (!undoStack.length) return;
    const redoSnap = snapshot(), snap = undoStack.pop();
    // back before New / Open: the steps of the drawing before it
    if (snap.drawingStart) { redoSnap.reopen = { steps: stepFrames }; stepFrames = snap.stepsBefore || []; }
    redoSnap.act = snap.act; redoSnap.subs = snap.subs; redoSnap.prevInfo = snap.prevInfo;   // the step comes back with redo
    redoStack.push(redoSnap);
    restore(snap);
    updateUndoButtons();
    showTrim();
  }

  function redo() {
    if (playback) stopPlayback();
    commitFloating();
    if (!redoStack.length) return;
    const undoSnap = snapshot(), snap = redoStack.pop();
    if (snap.reopen) { undoSnap.drawingStart = true; undoSnap.stepsBefore = stepFrames; stepFrames = snap.reopen.steps; }
    undoSnap.act = snap.act; undoSnap.subs = snap.subs; undoSnap.prevInfo = snap.prevInfo;
    undoStack.push(undoSnap);
    restore(snap);
    updateUndoButtons();
    showTrim();
  }

  function updateUndoButtons() {
    $('pxUndo').disabled = !undoStack.length;
    $('pxRedo').disabled = !redoStack.length;
    const last = $('pxLayerLast');
    if (last) last.disabled = !undoStack.length || layers.length >= MAX_LAYERS;
  }

  // the layer's pixels are about to change: a fresh copy, the snapshot keeps the old one
  function editLayer(layer) {
    layer.data = layer.data.slice();
    return layer.data;
  }

  /* ---------------- what changed: screen + panels ---------------- */
  let dirtyRect = null;        // part of the picture the panels have not got yet
  let renderQueued = false;

  // pixels changed by drawing: the step going on now ends later (see "last -> layer")
  function changed(x0, y0, x1, y1) {
    if (undoStack.length) undoStack[undoStack.length - 1].end = Date.now();
    sendAgain(x0, y0, x1, y1);
  }

  // shown and sent again, but nothing was drawn (undo, a failed send, Show)
  function sendAgain(x0, y0, x1, y1) {
    x0 = clamp(Math.floor(x0), 0, W - 1); x1 = clamp(Math.ceil(x1), 0, W - 1);
    y0 = clamp(Math.floor(y0), 0, H - 1); y1 = clamp(Math.ceil(y1), 0, H - 1);
    if (x1 < x0 || y1 < y0) return;
    if (!dirtyRect) dirtyRect = { x0, y0, x1, y1 };
    else {
      dirtyRect.x0 = Math.min(dirtyRect.x0, x0); dirtyRect.y0 = Math.min(dirtyRect.y0, y0);
      dirtyRect.x1 = Math.max(dirtyRect.x1, x1); dirtyRect.y1 = Math.max(dirtyRect.y1, y1);
    }
    compositeStale = true;
    queueRender();
    queuePanelSend();
    queueAutosave();
    thumbsStale = true;
  }
  function changedAll() { changed(0, 0, W - 1, H - 1); }

  function queueRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; render(); });
  }

  /* ---------------- putting the layers together ---------------- */

  // the layers put together into target (W x H x 3), over black
  function compositeLayers(list, target) {
    const n = W * H;
    const out = new Float32Array(n * 3);   // starts black: the LEDs are off
    for (const layer of list) {
      if (!layer.visible || layer.opacity <= 0 || !layer.data || layer.data.length !== n * 4) continue;
      const o = layer.opacity / 100 / 255;
      const d = adjustedData(layer);
      for (let i = 0, j = 0; i < n; i++, j += 3) {
        const a = d[i * 4 + 3] * o;
        if (a <= 0) continue;
        for (let c = 0; c < 3; c++) {
          const dst = out[j + c], src = d[i * 4 + c];
          out[j + c] = dst + (src - dst) * a;
        }
      }
    }
    target.set(out);   // a Uint8ClampedArray rounds to the nearest whole number by itself
    return target;
  }

  function composite() {
    if (!compositeStale) return;
    compositeStale = false;
    const n = W * H;
    if (rgb.length !== n * 3) rgb = new Uint8ClampedArray(n * 3);
    if (playback) { rgb.set(playbackPicture()); return; }   // Playback: a step of the past instead
    compositeLayers(layers, rgb);
  }

  /* ---------------- the screen ---------------- */
  let canvas, ctx, scale = 8;
  const picture = document.createElement('canvas');   // W x H, the composite at 1:1
  let pictureCtx = null;
  let hover = null;          // { x, y } under the pointer
  let shapePreview = null;   // the selection being dragged with the select tool

  function fitScale() {
    const zoom = $('pxZoom').value;
    if (zoom !== 'fit') return Number(zoom);
    const stage = $('pxStage');
    const width = Math.max(120, stage.clientWidth - 2);
    let s = Math.floor(width / W);
    // a tall picture (many panels) is not taller than most of the window
    const maxHeight = Math.max(240, window.innerHeight * 0.8);
    if (H * s > maxHeight) s = Math.max(2, Math.floor(maxHeight / H));
    return clamp(s, 2, 24);
  }

  function resizeCanvas() {
    scale = fitScale();
    const dpr = window.devicePixelRatio || 1;
    canvas.style.width = W * scale + 'px';
    canvas.style.height = H * scale + 'px';
    canvas.width = Math.round(W * scale * dpr);
    canvas.height = Math.round(H * scale * dpr);
    picture.width = W;
    picture.height = H;
    pictureCtx = picture.getContext('2d');
    queueRender();
  }

  function cssColor(name, fallback) {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value || fallback;
  }

  function render() {
    if (!canvas || $('pixelsApp').hidden) return;
    composite();
    const image = pictureCtx.createImageData(W, H);
    for (let i = 0, j = 0; i < W * H; i++, j += 3) {
      image.data[i * 4] = rgb[j]; image.data[i * 4 + 1] = rgb[j + 1]; image.data[i * 4 + 2] = rgb[j + 2]; image.data[i * 4 + 3] = 255;
    }
    pictureCtx.putImageData(image, 0, 0);
    const cw = canvas.width, ch = canvas.height, k = cw / W;
    ctx.imageSmoothingEnabled = false;
    if (k >= 4) {
      // like the panel: 2 mm round LEDs on a 4 mm grid, dark between them
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, cw, ch);
      const r = k / 4;
      for (let y = 0, j = 0; y < H; y++) {
        const cy = (y + 0.5) * k;
        for (let x = 0; x < W; x++, j += 3) {
          if (!(rgb[j] | rgb[j + 1] | rgb[j + 2])) continue;
          // 50% brighter than the numbers: lit LEDs glow brighter than the same color on a screen
          const R = Math.min(255, rgb[j] * 1.5 | 0), G = Math.min(255, rgb[j + 1] * 1.5 | 0), B = Math.min(255, rgb[j + 2] * 1.5 | 0);
          ctx.fillStyle = `rgb(${R},${G},${B})`;
          ctx.beginPath();
          ctx.arc((x + 0.5) * k, cy, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else {   // too small for round points
      ctx.drawImage(picture, 0, 0, cw, ch);
    }

    if ($('pxGrid').checked && k >= 5) {
      ctx.beginPath();
      for (let x = 1; x < W; x++) { const p = Math.round(x * k) + 0.5; ctx.moveTo(p, 0); ctx.lineTo(p, ch); }
      for (let y = 1; y < H; y++) { const p = Math.round(y * k) + 0.5; ctx.moveTo(0, p); ctx.lineTo(cw, p); }
      ctx.strokeStyle = 'rgba(128, 128, 128, 0.22)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    if ($('pxGrid').checked) {   // the edges between the panels, and the middle lines
      ctx.beginPath();
      for (let y = 32; y < H; y += 32) { const p = Math.round(y * k); ctx.moveTo(0, p); ctx.lineTo(cw, p); }
      ctx.strokeStyle = 'rgba(160, 160, 160, 0.55)';
      ctx.lineWidth = Math.max(1, Math.round(k / 8));
      ctx.stroke();
    }
    const mirrorX = $('pxMirrorX').checked, mirrorY = $('pxMirrorY').checked;
    if (mirrorX || mirrorY) {
      ctx.beginPath();
      if (mirrorX) { ctx.moveTo(cw / 2, 0); ctx.lineTo(cw / 2, ch); }
      if (mirrorY) { ctx.moveTo(0, ch / 2); ctx.lineTo(cw, ch / 2); }
      ctx.setLineDash([k, k]);
      ctx.strokeStyle = cssColor('--wait', '#e0a030');
      ctx.lineWidth = Math.max(1, Math.round(k / 6));
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (playback) { if (thumbsStale) renderThumbs(); return; }   // Playback: only the picture
    const sel = shapePreview || selection;
    const turned = !shapePreview && floating && floating.angle !== 0;   // scaled only: the selection box fits
    const lw = Math.max(1, Math.round(k / 6));
    // marching ants: black under white dashes
    const ants = () => {
      ctx.lineWidth = lw;
      ctx.strokeStyle = '#000';
      ctx.stroke();
      ctx.setLineDash([Math.max(2, k / 2), Math.max(2, k / 2)]);
      ctx.strokeStyle = '#fff';
      ctx.stroke();
      ctx.setLineDash([]);
    };
    if (turned) {   // the turned rectangle itself, not the box around it
      ctx.beginPath();
      floatingCorners(floating).forEach(([x, y], i) => (i ? ctx.lineTo(x * k, y * k) : ctx.moveTo(x * k, y * k)));
      ctx.closePath();
      ants();
    } else if (sel) {
      const x = sel.x * k, y = sel.y * k, w = sel.w * k, h = sel.h * k;
      ctx.beginPath();
      ctx.rect(x + lw / 2, y + lw / 2, w - lw, h - lw);
      ants();
    }
    if (tool === 'rotate' && !shapePreview && (selection || floating)) {   // the middle it turns around
      const c = pivotOf(), r = Math.max(4, k * 0.8);
      const x = c.x * k, y = c.y * k;
      ctx.beginPath();
      ctx.moveTo(x - r, y); ctx.lineTo(x + r, y);
      ctx.moveTo(x, y - r); ctx.lineTo(x, y + r);
      ctx.lineWidth = lw + 2;
      ctx.strokeStyle = '#000';
      ctx.stroke();
      ctx.lineWidth = lw;
      ctx.strokeStyle = cssColor('--wait', '#e0a030');
      ctx.stroke();
    }

    // the text cursor while typing
    if (typingText() && caretOn && tool === 'text' && window.PIXEL_FONTS) {
      const f = floating;
      const c = textCaret(textInput.selectionEnd);
      if (c) {
        const x = (f.x + (c.x - f.text.ox) * f.sx) * k, y = (f.y + (c.y - f.text.oy) * f.sy) * k;
        const w = Math.max(2, Math.round(k / 3)), h = c.h * f.sy * k;
        ctx.save();
        if (f.angle) {   // turned with the text, around its pivot
          const px = (f.x + f.px * f.sx) * k, py = (f.y + f.py * f.sy) * k;
          ctx.translate(px, py); ctx.rotate(f.angle * Math.PI / 180); ctx.translate(-px, -py);
        }
        ctx.fillStyle = '#000';
        ctx.fillRect(x - w / 2 - 1, y - 1, w + 2, h + 2);
        ctx.fillStyle = cssColor('--wait', '#e0a030');
        ctx.fillRect(x - w / 2, y, w, h);
        ctx.restore();
      }
    }

    // Playback: where the pen was
    if (playback) {
      const info = frameInfo.get(playback.frames[playback.pos]);
      if (info && info.pen) {
        ctx.lineWidth = Math.max(1, Math.round(k / 8));
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.strokeRect(info.pen[0] * k + 0.5, info.pen[1] * k + 0.5, k - 1, k - 1);
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
        ctx.strokeRect(info.pen[0] * k - 0.5, info.pen[1] * k - 0.5, k + 1, k + 1);
      }
    }

    // the brush under the pointer
    if (hover && BRUSH_TOOLS.has(tool)) {
      ctx.lineWidth = Math.max(1, Math.round(k / 10));
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
      if (tool === 'spray' && sprayRadius() > MAX_SIZE) {   // big: only its outline (a disc would be thousands of cells)
        for (const [cx, cy] of mirrorPoints(hover.x, hover.y)) { ctx.beginPath(); ctx.arc((cx + 0.5) * k, (cy + 0.5) * k, (sprayRadius() + 0.5) * k, 0, Math.PI * 2); ctx.stroke(); }
      }
      const cells = tool === 'spray' ? (sprayRadius() > MAX_SIZE ? [[0, 0]] : circleCells(sprayRadius())) : tool === 'distort' ? circleCells(opts.radius) : brushCells();
      for (const [cx, cy] of mirrorPoints(hover.x, hover.y)) {
        for (const [dx, dy] of cells) {
          const px = cx + dx, py = cy + dy;
          if (px < 0 || py < 0 || px >= W || py >= H) continue;
          ctx.fillRect(px * k, py * k, k, k);
        }
      }
    }
    if (thumbsStale) renderThumbs();
  }

  /* ---------------- brushes ---------------- */
  const BRUSH_TOOLS = new Set(['pencil', 'spray', 'line', 'rect', 'ellipse', 'distort', 'eraser']);

  // the pixels of the brush around its middle pixel
  function brushCells(size, shape) {
    size = size || opts.size;
    shape = shape || opts.shape;
    const cells = [];
    const lo = -Math.floor((size - 1) / 2);
    const r2 = (size / 2) * (size / 2) - 0.5;
    for (let dy = 0; dy < size; dy++) {
      for (let dx = 0; dx < size; dx++) {
        if (shape === 'round' && size >= 3) {
          const cx = dx + 0.5 - size / 2, cy = dy + 0.5 - size / 2;
          if (cx * cx + cy * cy > r2) continue;
        }
        cells.push([lo + dx, lo + dy]);
      }
    }
    return cells;
  }

  // a disc of radius r (spray, distort)
  function circleCells(r) {
    const cells = [];
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy <= r * r + r * 0.6) cells.push([dx, dy]);
    return cells;
  }

  function mirrorPoints(x, y) {
    const points = [[x, y]];
    const mx = $('pxMirrorX').checked, my = $('pxMirrorY').checked;
    if (mx) points.push([W - 1 - x, y]);
    if (my) points.push([x, H - 1 - y]);
    if (mx && my) points.push([W - 1 - x, H - 1 - y]);
    return points;
  }

  const inside = (x, y) => x >= 0 && y >= 0 && x < W && y < H
    && (!selection || (x >= selection.x && y >= selection.y && x < selection.x + selection.w && y < selection.y + selection.h));

  let stroke = null;   // the stroke being drawn: { layer, color, button, ... }

  function setPixel(data, x, y, c, a) {
    if (!inside(x, y)) return;
    const i = (y * W + x) * 4;
    data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = a === undefined ? 255 : a;
  }

  /* ---- Vary: solid colors, every pixel a little different ----
     Saturation and brightness move by up to +- jitterOf(tool) percent. The
     change depends only on the pixel and a seed (new for every stroke, fill or
     text), so a stroke that goes over the same pixel again, or a shape drawn
     again while it is dragged, keeps the same color there. Black stays black
     (LEDs off), white and grays only get lighter / darker. */
  let jitterSeed = 1;
  function jitterOf(id) {
    const v = opts.jitters && opts.jitters[id];
    return typeof v === 'number' && v > 0 && paintOf(id) !== 'gradient' ? Math.min(v, 50) : 0;
  }
  function newJitterSeed() { jitterSeed = (Math.random() * 0x7fffffff) | 0 || 1; return jitterSeed; }
  // two numbers from -1 to 1 for the pixel x, y
  function jitterNoise(x, y, seed) {
    let h = Math.imul(x + 0x9e37, 0x85ebca6b) ^ Math.imul(y + 0x7f4a, 0xc2b2ae35) ^ seed;
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
    h ^= h >>> 16;
    return [((h & 0xffff) / 0xffff) * 2 - 1, ((h >>> 16) / 0xffff) * 2 - 1];
  }
  function jitterColor(c, x, y, amount, seed) {
    const r = c[0] / 255, g = c[1] / 255, b = c[2] / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    if (max <= 0) return c;
    let hue = 0;
    const d = max - min;
    if (d > 0) {
      if (max === r) hue = ((g - b) / d) % 6;
      else if (max === g) hue = (b - r) / d + 2;
      else hue = (r - g) / d + 4;
      if (hue < 0) hue += 6;
    }
    const [ns, nv] = jitterNoise(x, y, seed);
    // white and grays have no hue to saturate: only their brightness varies
    const s = d > 0 ? clamp(d / max + ns * amount / 100, 0, 1) : 0, v = clamp(max + nv * amount / 100, 0, 1);
    const f = hue - Math.floor(hue), p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
    const rgbOf = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][Math.floor(hue) % 6];
    return [Math.round(rgbOf[0] * 255), Math.round(rgbOf[1] * 255), Math.round(rgbOf[2] * 255)];
  }
  // setPixel in the color, varied (Vary) for the tool in use
  function paintPixel(data, x, y, c) {
    const amount = jitterOf(tool);
    setPixel(data, x, y, amount ? jitterColor(c, x, y, amount, jitterSeed) : c);
  }

  function erasePixel(data, x, y) {
    if (!inside(x, y)) return;
    const i = (y * W + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = data[i + 3] = 0;
  }

  // one dab of the brush at x, y (and its mirror images)
  function stamp(x, y) {
    const data = stroke.layer.data;
    const color = stroke.color;
    const cells = brushCells();
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (const [mx, my] of mirrorPoints(x, y)) {
      for (const [dx, dy] of cells) {
        const px = mx + dx, py = my + dy;
        if (tool === 'eraser') erasePixel(data, px, py);
        else paintPixel(data, px, py, color);
      }
      const r = opts.size;
      x0 = Math.min(x0, mx - r); y0 = Math.min(y0, my - r); x1 = Math.max(x1, mx + r); y1 = Math.max(y1, my + r);
    }
    changed(x0, y0, x1, y1);
  }

  // every pixel on the way from a to b (Bresenham), the first one left out
  function walk(ax, ay, bx, by, each, withFirst) {
    let dx = Math.abs(bx - ax), dy = -Math.abs(by - ay);
    const sx = ax < bx ? 1 : -1, sy = ay < by ? 1 : -1;
    let err = dx + dy, x = ax, y = ay;
    if (withFirst) each(x, y);
    while (x !== bx || y !== by) {
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x += sx; }
      if (e2 <= dx) { err += dx; y += sy; }
      each(x, y);
    }
  }

  /* ---- spray ---- */
  function sprayRadius() { return clamp(opts.sprayRadius, 1, Math.max(W, H)); }

  // particles of 1 x 1 up to particle x particle pixels (random: any size in between);
  // gradient: the front color in the middle of the spray, the other one at its edge
  function sprayTick() {
    if (!stroke || !stroke.at) return;
    const data = stroke.layer.data;
    const r = sprayRadius();
    const count = Math.max(1, Math.round(opts.flow * (1 + Math.min(r, 64) / 4)));
    const big = Math.max(1, opts.particle);
    const put = stroke.put;
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    const sigma = r / 2;   // Gaussian: dense in the middle, thinning out, cut off at the radius
    for (let n = 0; n < count; n++) {
      let dx, dy;
      do {
        const u = 1 - Math.random(), angle = Math.random() * Math.PI * 2;
        const dist = sigma * Math.sqrt(-2 * Math.log(u));   // Box-Muller
        dx = Math.round(Math.cos(angle) * dist); dy = Math.round(Math.sin(angle) * dist);
      } while (dx * dx + dy * dy > r * r + r * 0.6);
      const size = opts.particleRandom ? 1 + Math.floor(Math.random() * big) : big;
      const cells = size > 1 ? brushCells(size, 'round') : [[0, 0]];
      const t = Math.sqrt(dx * dx + dy * dy) / r;
      for (const [mx, my] of mirrorPoints(stroke.at.x, stroke.at.y)) {
        for (const [cx, cy] of cells) {
          if (put) put(data, mx + dx + cx, my + dy + cy, t);
          else paintPixel(data, mx + dx + cx, my + dy + cy, stroke.color);
        }
        x0 = Math.min(x0, mx - r - big); y0 = Math.min(y0, my - r - big); x1 = Math.max(x1, mx + r + big); y1 = Math.max(y1, my + r + big);
      }
    }
    changed(x0, y0, x1, y1);
  }

  /* ---- distort ----
     Like "liquify": every pixel of the layer remembers where in the picture at the
     start of the stroke its color comes from (mapX / mapY, in fractions of a pixel).
     Each step moves these places a little and the pixel takes the color found
     there. So small, slow moves add up instead of being lost to rounding, and the
     colors stay the picture's own (no blurring). */
  function startDistort() {
    stroke.mapX = new Float32Array(W * H);
    stroke.mapY = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { stroke.mapX[y * W + x] = x; stroke.mapY[y * W + x] = y; }
  }

  // the map between pixels (bilinear): where the color of a point between pixels comes from
  function mapAt(map, x, y) {
    x = clamp(x, 0, W - 1); y = clamp(y, 0, H - 1);
    const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1);
    const fx = x - x0, fy = y - y0;
    const top = map[y0 * W + x0] * (1 - fx) + map[y0 * W + x1] * fx;
    const bottom = map[y1 * W + x0] * (1 - fx) + map[y1 * W + x1] * fx;
    return top * (1 - fy) + bottom * fy;
  }

  function copyPixel(data, i, src, x, y) {
    const j = (clamp(Math.round(y), 0, H - 1) * W + clamp(Math.round(x), 0, W - 1)) * 4;
    data[i] = src[j]; data[i + 1] = src[j + 1]; data[i + 2] = src[j + 2]; data[i + 3] = src[j + 3];
  }

  // one step around cx, cy; moveX / moveY: how far the pointer went since the last step (push)
  function distortAt(cx, cy, moveX, moveY) {
    const data = stroke.layer.data;
    const r = opts.radius;
    const k = opts.strength / 100;
    const mode = opts.distortMode;
    const scatterFrom = mode === 'scatter' ? data.slice() : null;
    const oldX = stroke.mapX.slice(), oldY = stroke.mapY.slice();
    const sign = mode === 'twirlLeft' || mode === 'pinch' ? -1 : 1;
    for (let dy = -r - 1; dy <= r + 1; dy++) {
      for (let dx = -r - 1; dx <= r + 1; dx++) {
        const px = Math.round(cx) + dx, py = Math.round(cy) + dy;
        const ox = px - cx, oy = py - cy;
        const dist = Math.sqrt(ox * ox + oy * oy);
        if (dist > r + 0.5 || !inside(px, py)) continue;
        const f = (1 - dist / (r + 0.5)) * k;    // strongest in the middle
        const i = py * W + px;
        if (mode === 'scatter') {
          if (Math.random() < f * 0.8) {
            const jump = 1 + Math.round(k * 2);
            copyPixel(data, i * 4, scatterFrom, px + Math.round((Math.random() * 2 - 1) * jump), py + Math.round((Math.random() * 2 - 1) * jump));
          }
          continue;
        }
        // where this pixel now looks, relative to where it looked before
        let sx, sy;
        if (mode === 'push') {
          const m = Math.min(1, f * 1.8);
          sx = px - moveX * m; sy = py - moveY * m;
        } else if (mode === 'twirl' || mode === 'twirlLeft') {
          const angle = -sign * f * 0.22;
          const cos = Math.cos(angle), sin = Math.sin(angle);
          sx = cx + ox * cos - oy * sin; sy = cy + ox * sin + oy * cos;
        } else {   // bulge: look nearer the middle (grows), pinch: further out (shrinks)
          const scale = 1 - sign * f * 0.12;
          sx = cx + ox * scale; sy = cy + oy * scale;
        }
        stroke.mapX[i] = mapAt(oldX, sx, sy);
        stroke.mapY[i] = mapAt(oldY, sx, sy);
        copyPixel(data, i * 4, stroke.base, stroke.mapX[i], stroke.mapY[i]);
      }
    }
    changed(cx - r - 2, cy - r - 2, cx + r + 2, cy + r + 2);
  }

  // twirl, bulge, pinch, scatter keep working while the pointer is held still
  function distortTick() {
    if (!stroke || !stroke.at || opts.distortMode === 'push') return;
    distortAt(stroke.at.x, stroke.at.y, 0, 0);
  }

  /* ---- line, rectangle, ellipse: drawn again from the start picture on every move ---- */
  function constrain(a, b, kind) {
    if (!stroke.shift) return b;
    const dx = b.x - a.x, dy = b.y - a.y;
    if (kind === 'line') {
      const adx = Math.abs(dx), ady = Math.abs(dy);
      if (adx > ady * 2) return { x: b.x, y: a.y };
      if (ady > adx * 2) return { x: a.x, y: b.y };
      const d = Math.max(adx, ady);
      return { x: a.x + Math.sign(dx) * d, y: a.y + Math.sign(dy) * d };
    }
    const d = Math.max(Math.abs(dx), Math.abs(dy));
    return { x: a.x + (dx < 0 ? -d : d), y: a.y + (dy < 0 ? -d : d) };
  }

  function ellipsePoints(x0, y0, x1, y1) {
    // A. Zingl's ellipse in a rectangle: right for even and odd sizes
    const points = [];
    const plot = (x, y) => points.push([x, y]);
    let a = Math.abs(x1 - x0), b = Math.abs(y1 - y0), b1 = b & 1;
    let dx = 4 * (1 - a) * b * b, dy = 4 * (b1 + 1) * a * a;
    let err = dx + dy + b1 * a * a, e2;
    if (x0 > x1) { x0 = x1; x1 += a; }
    if (y0 > y1) y0 = y1;
    y0 += (b + 1) >> 1; y1 = y0 - b1;
    a *= 8 * a; b1 = 8 * b * b;
    do {
      plot(x1, y0); plot(x0, y0); plot(x0, y1); plot(x1, y1);
      e2 = 2 * err;
      if (e2 <= dy) { y0++; y1--; err += dy += a; }
      if (e2 >= dx || 2 * err > dy) { x0++; x1--; err += dx += b1; }
    } while (x0 <= x1);
    while (y0 - y1 <= b) {
      plot(x0 - 1, y0); plot(x1 + 1, y0++); plot(x0 - 1, y1); plot(x1 + 1, y1--);
    }
    return points;
  }

  function drawShape(to) {
    const layer = stroke.layer;
    layer.data.set(stroke.base);
    const from = stroke.start;
    const end = constrain(from, to, tool);
    const outline = [];
    const rows = new Map();   // y -> [min x, max x] for a filled shape
    const add = (x, y) => {
      outline.push([x, y]);
      const row = rows.get(y);
      if (!row) rows.set(y, [x, x]);
      else { row[0] = Math.min(row[0], x); row[1] = Math.max(row[1], x); }
    };
    if (tool === 'line') walk(from.x, from.y, end.x, end.y, add, true);
    else if (tool === 'rect') {
      const x0 = Math.min(from.x, end.x), x1 = Math.max(from.x, end.x), y0 = Math.min(from.y, end.y), y1 = Math.max(from.y, end.y);
      for (let x = x0; x <= x1; x++) { add(x, y0); add(x, y1); }
      for (let y = y0; y <= y1; y++) { add(x0, y); add(x1, y); }
    } else {
      for (const [x, y] of ellipsePoints(from.x, from.y, end.x, end.y)) add(x, y);
    }
    const data = layer.data;
    if (opts.filled && tool !== 'line') {
      for (const [y, [xa, xb]] of rows) {
        for (let x = xa; x <= xb; x++) for (const [mx, my] of mirrorPoints(x, y)) paintPixel(data, mx, my, stroke.color);
      }
    }
    const cells = brushCells(opts.size, tool === 'line' ? opts.shape : 'square');
    // a line with Paint = gradient: from the front color where it starts to the other at its end
    const put = tool === 'line' && paintOf('line') === 'gradient' && (end.x !== from.x || end.y !== from.y)
      ? gradientPainter(stroke.color, [from.x + 0.5, from.y + 0.5, end.x - from.x, end.y - from.y]) : null;
    for (const [x, y] of outline) {
      const mirrors = mirrorPoints(x, y);
      for (let m = 0; m < mirrors.length; m++) {
        const [mx, my] = mirrors[m];
        for (const [dx, dy] of cells) {
          if (!put) { paintPixel(data, mx + dx, my + dy, stroke.color); continue; }
          // the mirrored lines run the same way as the drawn one: t from the drawn point
          const sx = mx === x ? x + dx : x - dx, sy = my === y ? y + dy : y - dy;
          put(data, mx + dx, my + dy, sx, sy);
        }
      }
    }
    changedAll();
  }

  function gradientAt(x, y, ax, ay, dx, dy, len2) {
    const px = x - ax, py = y - ay;
    const along = (px * dx + py * dy) / len2;   // 0 at the start, 1 at the end
    switch (opts.gradType) {
      case 'reflected': return Math.abs(along);
      case 'radial': return Math.sqrt((px * px + py * py) / len2);
      case 'diamond': return Math.abs(along) + Math.abs(px * dy - py * dx) / len2;
      case 'angle': {
        const a = (Math.atan2(py, px) - Math.atan2(dy, dx)) / (Math.PI * 2);
        return a - Math.floor(a);
      }
      default: return along;
    }
  }

  // Paint = gradient (fill, line, spray, text): t = 0 is
  // the front color c0, 1 the other color (or nothing), in bands when Steps >= 2
  function gradientStep(t, x, y) {
    t = clamp(t, 0, 1);
    const steps = opts.gradSteps;
    if (steps < 2) return t;
    const s = t * (steps - 1);
    let level = Math.floor(s);
    if (opts.gradDither) { if ((BAYER4[(y & 3) * 4 + (x & 3)] + 0.5) / 16 < s - level) level++; }
    else level = Math.round(s);
    return Math.min(level, steps - 1) / (steps - 1);
  }

  function gradientPixel(data, i, t, c0, c1) {
    if (opts.gradTo !== 'transparent') {
      data[i] = c0[0] + (c1[0] - c0[0]) * t; data[i + 1] = c0[1] + (c1[1] - c0[1]) * t; data[i + 2] = c0[2] + (c1[2] - c0[2]) * t;
      data[i + 3] = 255;
    } else {   // the front color, less and less of it, over what the layer has
      const a = 1 - t, ba = data[i + 3] / 255, out = a + ba * (1 - a);
      if (out <= 0) return;
      for (let ch = 0; ch < 3; ch++) data[i + ch] = (c0[ch] * a + data[i + ch] * ba * (1 - a)) / out;
      data[i + 3] = out * 255;
    }
  }

  function paintOf(id) { return (opts.paints && opts.paints[id]) === 'gradient' ? 'gradient' : 'solid'; }

  // the painter of a tool: put(data, x, y, t) with t from 0 to 1 (spray: how far
  // from the middle), or put(data, x, y, sx, sy) where sx, sy is the point (in
  // the picture, before mirroring) whose place on the line a -> a + d gives t.
  // null: paint solid with c0
  function gradientPainter(c0, line) {
    const c1 = c0 === front ? back : front;
    const [ax, ay, dx, dy] = line || [0, 0, 1, 0];
    const len2 = dx * dx + dy * dy || 1;
    return (data, x, y, sx, sy) => {
      if (!inside(x, y)) return;
      const t = sy === undefined ? sx : gradientAt(sx + 0.5, sy + 0.5, ax, ay, dx, dy, len2);
      gradientPixel(data, (y * W + x) * 4, gradientStep(t, x, y), c0, c1);
    };
  }

  // across a box: linear types from its top to its bottom, the others from its middle out
  function boxGradientLine(x, y, w, h) {
    if (opts.gradType === 'linear') return [x + w / 2, y, 0, h];
    if (opts.gradType === 'reflected') return [x + w / 2, y + h / 2, 0, h / 2];
    return [x + w / 2, y + h / 2, 0, Math.max(w, h) / 2];
  }

  /* ---- text ---- */
  // The fonts come from the board (/fonts.js, made by tools/build_web_page.py
  // from the pixel fonts), loaded the first time Text is used.
  let fontsLoading = null, fontsFailed = false;
  function loadFonts() {
    if (window.PIXEL_FONTS) return Promise.resolve();
    if (!fontsLoading) {
      fontsLoading = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = '/fonts.js';
        script.onload = () => (window.PIXEL_FONTS ? resolve() : reject(new Error('no fonts')));
        script.onerror = () => reject(new Error('no fonts'));
        document.head.appendChild(script);
      }).then(() => { fontsFailed = false; }, error => { fontsLoading = null; fontsFailed = true; throw error; });
    }
    return fontsLoading;
  }

  const fromBase64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
  function fontByName(name) {
    const fonts = window.PIXEL_FONTS;
    if (!fonts) return null;
    const font = fonts.find(f => f.name === name) || fonts[0];
    if (!font.bitData) { font.bitData = fromBase64(font.bits); font.glyphData = fromBase64(font.glyphs); }
    return font;
  }

  // Latin-1 (the Euro sign sits at 0x80); a letter the font does not have: '?'
  function glyphOf(font, code) {
    if (code === 0x20ac) code = 0x80;
    if (code < 32 || code > 255) code = 63;
    const g = font.glyphData;
    let i = (code - 32) * 7;
    if (g[i + 4] === 0 && g[i + 2] === 0 && code !== 32) i = (63 - 32) * 7;
    return { offset: g[i] | (g[i + 1] << 8), w: g[i + 2], h: g[i + 3], advance: g[i + 4], xo: (g[i + 5] << 24) >> 24, yo: (g[i + 6] << 24) >> 24 };
  }

  // the text of the options in one color: pix as small as its pixels, and
  // where it sits (ox, oy) from the top left of the first line
  function renderText(color, seed) {
    const font = fontByName(opts.textFont);
    if (!font) return null;
    const k = opts.textScale, gap = opts.textSpacing;
    const lines = String(opts.textValue).split('\n').map(line => Array.from(line, ch => glyphOf(font, ch.codePointAt(0))));
    const widths = lines.map(glyphs => glyphs.reduce((sum, g, i) => sum + g.advance + (i ? gap : 0), 0));
    const widest = Math.max(0, ...widths);
    const dots = [];
    lines.forEach((glyphs, row) => {
      let pen = opts.textAlign === 'center' ? Math.floor((widest - widths[row]) / 2) : opts.textAlign === 'right' ? widest - widths[row] : 0;
      const baseline = row * font.lineHeight + font.ascent;
      for (const g of glyphs) {
        for (let y = 0; y < g.h; y++) {
          for (let x = 0; x < g.w; x++) {
            const bit = y * g.w + x;
            if (font.bitData[g.offset + (bit >> 3)] & (0x80 >> (bit & 7))) dots.push(pen + g.xo + x, baseline + g.yo + y);
          }
        }
        pen += g.advance + gap;
      }
    });
    if (!dots.length) return { pix: new Uint8ClampedArray(4), w: 1, h: 1, ox: 0, oy: 0 };   // nothing to see (yet)
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < dots.length; i += 2) {
      x0 = Math.min(x0, dots[i]); x1 = Math.max(x1, dots[i]); y0 = Math.min(y0, dots[i + 1]); y1 = Math.max(y1, dots[i + 1]);
    }
    const w = (x1 - x0 + 1) * k, h = (y1 - y0 + 1) * k;
    const pix = new Uint8ClampedArray(w * h * 4);
    // Paint = gradient: over the box of the text (to the other color; "nothing" fades it out)
    const grad = paintOf('text') === 'gradient' ? boxGradientLine(0, 0, w, h) : null;
    const other = color === front ? back : front;
    const len2 = grad ? (grad[2] * grad[2] + grad[3] * grad[3]) || 1 : 1;
    const amount = jitterOf('text');
    for (let i = 0; i < dots.length; i += 2) {
      const bx = (dots[i] - x0) * k, by = (dots[i + 1] - y0) * k;
      for (let dy = 0; dy < k; dy++) {
        for (let dx = 0; dx < k; dx++) {
          const p = ((by + dy) * w + bx + dx) * 4;
          if (grad) {
            const t = gradientStep(gradientAt(bx + dx + 0.5, by + dy + 0.5, grad[0], grad[1], grad[2], grad[3], len2), bx + dx, by + dy);
            gradientPixel(pix, p, t, color, other);
            continue;
          }
          const c = amount ? jitterColor(color, bx + dx, by + dy, amount, seed || 1) : color;
          pix[p] = c[0]; pix[p + 1] = c[1]; pix[p + 2] = c[2]; pix[p + 3] = 255;
        }
      }
    }
    return { pix, w, h, ox: x0 * k, oy: y0 * k };
  }

  // the text, lifted at x, y (the top left of its first line): Move, Rotate
  // and Scale work on it, typing changes it until it is applied
  function placeText(x, y) {
    commitFloating();
    const layer = activeLayer();
    if (!layer) return;
    if (!window.PIXEL_FONTS) { status(fontsFailed ? 'The fonts could not be loaded from the board.' : 'The fonts are still loading.'); return; }
    if (!layer.visible) status('This layer is hidden: switch on its eye to see what you draw.');
    opts.textValue = '';   // a new text: typed straight onto the picture
    saveOptions();
    const seed = newJitterSeed();
    const t = renderText(front, seed);
    pushUndo();
    floating = makeFloating(layer, layer.data.slice(), t.pix, x + t.ox, y + t.oy, t.w, t.h, false);
    floating.text = { ox: t.ox, oy: t.oy, color: front.slice(), seed, vary: jitterOf('text') };
    applyFloating();
    useColor(front);
    showOptions();
    focusTextInput();
  }

  // the lifted text again, after the text, font, size ... changed (it stays where it is)
  function updateText() {
    const f = floating;
    if (!f || !f.text || !window.PIXEL_FONTS) return;
    const t = renderText(f.text.color, f.text.seed);
    const ax = f.x - f.text.ox, ay = f.y - f.text.oy;
    floating = Object.assign(makeFloating(f.layer, f.hole, t.pix, ax + t.ox, ay + t.oy, t.w, t.h, false),
      { angle: f.angle, sx: f.sx, sy: f.sy, text: { ox: t.ox, oy: t.oy, color: f.text.color, seed: f.text.seed, vary: jitterOf('text') } });
    applyFloating();
    placeTextInput();
  }

  /* ---- typing the text on the picture ----
     A hidden text field sits where the text is (so phones open their keyboard
     and accents / input methods work); what is typed goes straight into the
     text on the picture, with a blinking cursor there. Enter: a new line.
     Esc or Ctrl + Enter (and a click outside the text, another tool) keeps it. */
  let textInput = null, caretTimer = null, caretOn = true;
  function textInputField() {
    if (textInput) return textInput;
    textInput = document.createElement('textarea');
    textInput.id = 'pxTextInput';
    textInput.tabIndex = -1;   // invisible: only the Text tool focuses it, not the Tab key
    textInput.className = 'px-text-input';
    textInput.spellcheck = false;
    textInput.autocomplete = 'off';
    textInput.setAttribute('autocapitalize', 'off');
    textInput.setAttribute('autocorrect', 'off');
    textInput.setAttribute('aria-label', tr('Text'));
    textInput.addEventListener('input', () => {
      if (!(floating && floating.text)) return;
      opts.textValue = textInput.value;
      saveOptions();
      caretOn = true;
      updateText();
      showTextNote();
    });
    textInput.addEventListener('keydown', e => {
      const ctrl = e.ctrlKey || e.metaKey;
      if (e.key === 'Escape' || e.key === 'Tab' || (e.key === 'Enter' && ctrl)) {
        e.preventDefault();
        commitFloating(); setSelection(null); showOptions();
      } else if (ctrl && e.key.toLowerCase() === 's') {
        e.preventDefault();
        commitFloating(); setSelection(null); showOptions(); save();
      }
    });
    // the cursor follows arrow keys, Home / End and clicks in the field
    for (const type of ['keyup', 'select', 'click']) textInput.addEventListener(type, () => { caretOn = true; queueRender(); });
    textInput.addEventListener('focus', () => {
      caretOn = true;
      clearInterval(caretTimer);
      caretTimer = setInterval(() => { caretOn = !caretOn; queueRender(); }, 530);
      queueRender();
    });
    textInput.addEventListener('blur', () => { clearInterval(caretTimer); caretTimer = null; queueRender(); showTextNote(); });
    $('pxStage').appendChild(textInput);
    return textInput;
  }

  const typingText = () => !!(textInput && document.activeElement === textInput && floating && floating.text);

  // the hidden field over the text (where a phone scrolls to, where accents pop up)
  function placeTextInput() {
    if (!textInput || !floating || !floating.text || !canvas) return;
    const k = canvas.getBoundingClientRect().width / W || 1;
    textInput.style.left = (canvas.offsetLeft + floating.x * k) + 'px';
    textInput.style.top = (canvas.offsetTop + floating.y * k) + 'px';
  }

  function focusTextInput() {
    if (!(floating && floating.text)) return;
    const field = textInputField();
    if (field.value !== String(opts.textValue)) field.value = String(opts.textValue);
    placeTextInput();
    field.focus({ preventScroll: true });
    const end = field.value.length;
    field.setSelectionRange(end, end);
    showTextNote();
  }

  // the note under Text: whether typing goes into the text now
  function showTextNote() {
    const n = $('pxTextNote');
    if (n) n.textContent = tr(!(floating && floating.text) ? 'Click the picture where the text goes (its top left corner) and type. Click a text written before to change it.'
      : document.activeElement === textInput ? 'Type: the text appears on the picture. Enter: a new line. Esc, a click outside the text or another tool keeps it. Drag it to move it.'
      : 'Click the text to type again, drag it to move it. Enter or a click outside it keeps it.');
  }

  // where the cursor is in the text: a line from x, y down h pixels (picture
  // pixels, before the text is scaled), for the caret at index in opts.textValue
  function textCaret(index) {
    const font = fontByName(opts.textFont);
    if (!font) return null;
    const k = opts.textScale, gap = opts.textSpacing;
    const lines = String(opts.textValue).split('\n');
    const widths = lines.map(line => Array.from(line).reduce((sum, ch, i) => sum + glyphOf(font, ch.codePointAt(0)).advance + (i ? gap : 0), 0));
    const widest = Math.max(0, ...widths);
    const before = String(opts.textValue).slice(0, index).split('\n');
    const row = before.length - 1, col = Array.from(before[row]);
    let pen = opts.textAlign === 'center' ? Math.floor((widest - widths[row]) / 2) : opts.textAlign === 'right' ? widest - widths[row] : 0;
    for (const ch of col) pen += glyphOf(font, ch.codePointAt(0)).advance + gap;
    if (col.length) pen -= gap;
    return { x: pen * k, y: row * font.lineHeight * k, h: font.lineHeight * k };
  }

  /* A written text, remembered on its layer: what it says, how it looks, where
     it is, and the pixels of its box without it (under) and with it (over).
     Clicking it again with Text takes it off the layer and writes it anew;
     pixels drawn over it since then stay. null: nothing of it on the picture. */
  const MAX_TEXTS = 64;
  function textRecord(f) {
    if (!/\S/.test(String(opts.textValue))) return null;
    const corners = floatingCorners(f);
    const x0 = Math.max(0, Math.floor(Math.min(...corners.map(c => c[0])) + 1e-6)), x1 = Math.min(W, Math.ceil(Math.max(...corners.map(c => c[0])) - 1e-6));
    const y0 = Math.max(0, Math.floor(Math.min(...corners.map(c => c[1])) + 1e-6)), y1 = Math.min(H, Math.ceil(Math.max(...corners.map(c => c[1])) - 1e-6));
    if (x1 <= x0 || y1 <= y0) return null;
    const box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    const under = copyRect(f.hole, box), over = copyRect(f.layer.data, box);
    if (under.every((v, i) => v === over[i])) return null;
    return {
      x: f.x - f.text.ox, y: f.y - f.text.oy,
      value: String(opts.textValue), font: opts.textFont, scale: opts.textScale, spacing: opts.textSpacing, align: opts.textAlign,
      color: f.text.color.slice(), seed: f.text.seed, vary: f.text.vary, angle: f.angle, sx: f.sx, sy: f.sy,
      box, under, over,
    };
  }

  // how many of the text's pixels are still on the layer as it left them (0 - 1)
  function textStillThere(layer, rec) {
    const { box, under, over } = rec;
    let changed = 0, same = 0;
    for (let y = 0; y < box.h; y++) {
      const ty = box.y + y;
      for (let x = 0; x < box.w; x++) {
        const tx = box.x + x, j = (y * box.w + x) * 4;
        if (over[j] === under[j] && over[j + 1] === under[j + 1] && over[j + 2] === under[j + 2] && over[j + 3] === under[j + 3]) continue;
        changed++;
        if (tx >= W || ty >= H) continue;
        const i = (ty * W + tx) * 4, d = layer.data;
        if (d[i] === over[j] && d[i + 1] === over[j + 1] && d[i + 2] === over[j + 2] && d[i + 3] === over[j + 3]) same++;
      }
    }
    return changed ? same / changed : 0;
  }

  // the topmost text of the layer under p (index into layer.texts), or -1;
  // texts that are gone (painted over, flipped, cleared) are forgotten
  function textAt(layer, p) {
    const texts = layer.texts || [];
    const kept = texts.filter(rec => textStillThere(layer, rec) >= 0.5);
    if (kept.length !== texts.length) layer.texts = kept;
    for (let i = kept.length - 1; i >= 0; i--) {
      const b = kept[i].box;
      if (p.x >= b.x && p.y >= b.y && p.x < b.x + b.w && p.y < b.y + b.h) return i;
    }
    return -1;
  }

  // the remembered text lifted again: typing, font, size ... change it, as when it was written
  function editText(layer, index) {
    commitFloating();
    if (!window.PIXEL_FONTS) { status(fontsFailed ? 'The fonts could not be loaded from the board.' : 'The fonts are still loading.'); return false; }
    const rec = layer.texts[index];
    pushUndo();
    layer.texts = layer.texts.filter((_, i) => i !== index);
    const hole = layer.data.slice();
    const { box, under, over } = rec;
    for (let y = 0; y < box.h; y++) {
      const ty = box.y + y;
      if (ty >= H) break;
      for (let x = 0; x < box.w; x++) {
        const tx = box.x + x;
        if (tx >= W) break;
        const i = (ty * W + tx) * 4, j = (y * box.w + x) * 4;
        // only where the layer still has the text's own pixel
        if (hole[i] === over[j] && hole[i + 1] === over[j + 1] && hole[i + 2] === over[j + 2] && hole[i + 3] === over[j + 3]) {
          hole[i] = under[j]; hole[i + 1] = under[j + 1]; hole[i + 2] = under[j + 2]; hole[i + 3] = under[j + 3];
        }
      }
    }
    Object.assign(opts, { textValue: rec.value, textFont: rec.font, textScale: rec.scale, textSpacing: rec.spacing, textAlign: rec.align });
    opts.jitters = Object.assign({}, opts.jitters, { text: rec.vary || 0 });   // its own Vary, not the one of the text before
    saveOptions();
    const seed = rec.seed || 1;
    const t = renderText(rec.color, seed);
    floating = Object.assign(makeFloating(layer, hole, t.pix, rec.x + t.ox, rec.y + t.oy, t.w, t.h, false),
      { angle: rec.angle, sx: rec.sx, sy: rec.sy, text: { ox: t.ox, oy: t.oy, color: rec.color.slice(), seed, vary: jitterOf('text') } });
    applyFloating();
    front = rec.color.slice();
    showColors();
    showOptions();
    focusTextInput();
    return true;
  }

  function optionChanged(key) {
    if (key.startsWith('text') || (key.startsWith('grad') && tool === 'text')) updateText();
  }

  const insideFloating = p => floating && selection && p.x >= selection.x && p.y >= selection.y
    && p.x < selection.x + selection.w && p.y < selection.y + selection.h;

  /* ---------------- selection, cut, copy, paste, move ---------------- */
  function normalizeRect(a, b) {
    const x0 = clamp(Math.min(a.x, b.x), 0, W - 1), x1 = clamp(Math.max(a.x, b.x), 0, W - 1);
    const y0 = clamp(Math.min(a.y, b.y), 0, H - 1), y1 = clamp(Math.max(a.y, b.y), 0, H - 1);
    return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }

  function setSelection(rect) {
    commitFloating();
    selection = rect;
    queueRender();
    showOptions();
  }

  function selectAll() { setSelection({ x: 0, y: 0, w: W, h: H }); }

  function copyRect(data, rect) {
    const pix = new Uint8ClampedArray(rect.w * rect.h * 4);
    for (let y = 0; y < rect.h; y++) {
      const from = ((rect.y + y) * W + rect.x) * 4;
      pix.set(data.subarray(from, from + rect.w * 4), y * rect.w * 4);
    }
    return pix;
  }

  function clearRect(data, rect) {
    for (let y = rect.y; y < rect.y + rect.h; y++) data.fill(0, (y * W + rect.x) * 4, (y * W + rect.x + rect.w) * 4);
  }

  /* Lifted pixels (Move, Rotate, Scale, Paste): pix is a w x h copy of what was
     selected, hole the layer without it. x, y place pix on the picture, angle
     (degrees, clockwise) turns it around its pivot (px, py inside pix), sx, sy
     make it wider / taller (the top left corner stays at x, y). Every
     change is drawn again from pix, so turning a few times in a row does not
     wear the pixels down; only Apply (or any other tool) makes it final.
     whole: no selection, the whole layer moves (and wraps around if asked). */
  function makeFloating(layer, hole, pix, x, y, w, h, whole) {
    // the pivot sits where turning by 90 degrees puts every pixel exactly on a
    // pixel again: both coordinates whole numbers, or both halves
    const px = w / 2, py = h / 2 - ((w - h) % 2 !== 0 ? 0.5 : 0);
    return { layer, hole, pix, x, y, w, h, whole, angle: 0, px, py, sx: 1, sy: 1 };
  }

  // one lifted pixel over the layer (the alpha of src: 0 - 255)
  function blendOver(data, d, r, g, b, a255) {
    const a = a255 / 255;
    if (a <= 0) return;
    const da = data[d + 3] / 255, oa = a + da * (1 - a);
    data[d] = (r * a + data[d] * da * (1 - a)) / oa;
    data[d + 1] = (g * a + data[d + 1] * da * (1 - a)) / oa;
    data[d + 2] = (b * a + data[d + 2] * da * (1 - a)) / oa;
    data[d + 3] = oa * 255;
  }

  const isTransformed = f => f.angle !== 0 || f.sx !== 1 || f.sy !== 1;

  // the corners of the lifted pixels on the picture, scaled and turned (top left, top right, bottom right, bottom left)
  function floatingCorners(f) {
    const a = f.angle * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
    const cx = f.x + f.px * f.sx, cy = f.y + f.py * f.sy;
    return [[0, 0], [f.w, 0], [f.w, f.h], [0, f.h]].map(([lx, ly]) => {
      const dx = (lx - f.px) * f.sx, dy = (ly - f.py) * f.sy;
      return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
    });
  }

  // turned / scaled: every pixel of the picture looks back to where in pix it comes from
  function applyTurned(f, data) {
    const a = f.angle * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
    const cx = f.x + f.px * f.sx, cy = f.y + f.py * f.sy;
    const wrap = f.whole && opts.wrap && f.sx === 1 && f.sy === 1;   // scaled: no tiles
    let x0 = 0, y0 = 0, x1 = W, y1 = H;
    if (!wrap) {
      const corners = floatingCorners(f);
      x0 = Math.max(0, Math.floor(Math.min(...corners.map(c => c[0])))); x1 = Math.min(W, Math.ceil(Math.max(...corners.map(c => c[0]))));
      y0 = Math.max(0, Math.floor(Math.min(...corners.map(c => c[1])))); y1 = Math.min(H, Math.ceil(Math.max(...corners.map(c => c[1]))));
    }
    const pix = f.pix, w = f.w, h = f.h;
    // the color at a pixel of pix, premultiplied with its alpha (outside: nothing, or wrapped)
    const tap = (ix, iy, out, weight) => {
      if (wrap) { ix = ((ix % w) + w) % w; iy = ((iy % h) + h) % h; } else if (ix < 0 || iy < 0 || ix >= w || iy >= h) return;
      const s = (iy * w + ix) * 4, pa = pix[s + 3] * weight;
      out[0] += pix[s] * pa; out[1] += pix[s + 1] * pa; out[2] += pix[s + 2] * pa; out[3] += pa;
    };
    const sum = [0, 0, 0, 0];
    for (let ty = y0; ty < y1; ty++) {
      for (let tx = x0; tx < x1; tx++) {
        const dx = tx + 0.5 - cx, dy = ty + 0.5 - cy;
        const sx = (dx * cos + dy * sin) / f.sx + f.px, sy = (-dx * sin + dy * cos) / f.sy + f.py;   // in pix, between pixels
        sum[0] = sum[1] = sum[2] = sum[3] = 0;
        if (opts.rotateSmooth) {   // between the four nearest pixels (new in-between colors, soft edges)
          const fx = sx - 0.5, fy = sy - 0.5, ix = Math.floor(fx), iy = Math.floor(fy), u = fx - ix, v = fy - iy;
          tap(ix, iy, sum, (1 - u) * (1 - v)); tap(ix + 1, iy, sum, u * (1 - v));
          tap(ix, iy + 1, sum, (1 - u) * v); tap(ix + 1, iy + 1, sum, u * v);
        } else tap(Math.floor(sx), Math.floor(sy), sum, 1);   // the nearest pixel: only the drawing's own colors
        if (sum[3] <= 0) continue;
        blendOver(data, (ty * W + tx) * 4, sum[0] / sum[3], sum[1] / sum[3], sum[2] / sum[3], sum[3]);
      }
    }
  }

  // the lifted pixels over the rest of the layer, at their new place
  function applyFloating() {
    const f = floating;
    const data = f.hole.slice();
    if (isTransformed(f)) applyTurned(f, data);
    else {
      for (let y = 0; y < f.h; y++) {
        for (let x = 0; x < f.w; x++) {
          let tx = f.x + x, ty = f.y + y;
          if (f.whole && opts.wrap) { tx = ((tx % W) + W) % W; ty = ((ty % H) + H) % H; }
          if (tx < 0 || ty < 0 || tx >= W || ty >= H) continue;
          const s = (y * f.w + x) * 4;
          blendOver(data, (ty * W + tx) * 4, f.pix[s], f.pix[s + 1], f.pix[s + 2], f.pix[s + 3]);
        }
      }
    }
    f.layer.data = data;
    if (!f.whole) {   // the selection goes with the pixels (around them when turned), as far as it is on the picture
      const corners = floatingCorners(f);
      // a hair inside, so a turn by 90 degrees does not grow the box by one pixel from rounding
      const x0 = Math.max(0, Math.floor(Math.min(...corners.map(c => c[0])) + 1e-6)), x1 = Math.min(W, Math.ceil(Math.max(...corners.map(c => c[0])) - 1e-6));
      const y0 = Math.max(0, Math.floor(Math.min(...corners.map(c => c[1])) + 1e-6)), y1 = Math.min(H, Math.ceil(Math.max(...corners.map(c => c[1])) - 1e-6));
      selection = x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
    }
    changedAll();
  }

  function liftFloating() {
    if (floating) return;
    const layer = activeLayer();
    pushUndo();
    if (selection) {
      const pix = copyRect(layer.data, selection);
      const hole = layer.data.slice();
      clearRect(hole, selection);
      floating = makeFloating(layer, hole, pix, selection.x, selection.y, selection.w, selection.h, false);
    } else {
      floating = makeFloating(layer, newData(), layer.data.slice(), 0, 0, W, H, true);
    }
  }

  // the moved pixels stay where they are now (they are in the layer already);
  // a text is remembered (to change it later) and not selected any more
  function commitFloating() {
    const f = floating;
    floating = null;
    if (f && f.text) {
      if (textInput && document.activeElement === textInput) textInput.blur();
      const rec = textRecord(f);
      if (rec) f.layer.texts = (f.layer.texts || []).concat(rec).slice(-MAX_TEXTS);   // a new array: the undo snapshots keep the old one
      selection = null;
      queueRender();
    }
  }

  function moveBy(dx, dy) {
    liftFloating();
    floating.x += dx;
    floating.y += dy;
    applyFloating();
  }

  function nudge(dx, dy) {
    // one undo step per key press would fill the stack: arrow keys in a row share one
    const now = Date.now();
    if (!floating || now - lastNudgeAt > 1500) { commitFloating(); liftFloating(); }
    lastNudgeAt = now;
    moveBy(dx, dy);
  }
  let lastNudgeAt = 0;

  function copySelection() {
    if (!selection) return false;
    commitFloating();
    clipboard = { pix: copyRect(activeLayer().data, selection), x: selection.x, y: selection.y, w: selection.w, h: selection.h };
    status(tr('Copied {0} x {1} pixels.', selection.w, selection.h));
    return true;
  }

  function clearSelection() {
    commitFloating();
    const layer = activeLayer();
    pushUndo('Clear selection');
    clearRect(editLayer(layer), selection || { x: 0, y: 0, w: W, h: H });
    changedAll();
  }

  function cutSelection() {
    if (!copySelection()) { status('Select a rectangle first (Select / cut tool), then cut.'); return; }
    clearSelection();
    status(tr('Cut {0} x {1} pixels: Paste puts them back, the Move tool moves them.', clipboard.w, clipboard.h));
  }

  function paste(toNewLayer) {
    if (!clipboard) { status('Nothing to paste yet: select and copy or cut first.'); return; }
    commitFloating();
    if (toNewLayer) addLayer();
    const layer = activeLayer();
    pushUndo('Paste');
    const x = clamp(clipboard.x, 0, Math.max(0, W - clipboard.w)), y = clamp(clipboard.y, 0, Math.max(0, H - clipboard.h));
    floating = makeFloating(layer, layer.data.slice(), clipboard.pix.slice(), x, y, clipboard.w, clipboard.h, false);
    applyFloating();
    setTool('move');
    status('Pasted: drag it with the Move tool (or the arrow keys), Esc keeps it there.');
  }

  function selectionToLayer() {
    if (!selection) { status('Select a rectangle first.'); return; }
    copySelection();
    clearSelection();
    paste(true);
  }

  /* ---------------- rotate ---------------- */
  // -180 < angle <= 180, whole degrees
  function normalAngle(angle) {
    angle = Math.round(angle) % 360;
    if (angle > 180) angle -= 360;
    if (angle <= -180) angle += 360;
    return angle;
  }

  // the middle the pixels turn around, on the picture (before anything is lifted: of the selection)
  function pivotOf() {
    if (floating) return { x: floating.x + floating.px * floating.sx, y: floating.y + floating.py * floating.sy };
    const r = selection || { x: 0, y: 0, w: W, h: H };
    const f = makeFloating(null, null, null, r.x, r.y, r.w, r.h, !selection);
    return { x: f.x + f.px, y: f.y + f.py };
  }

  // the selection (no selection: the whole layer) to this angle; one undo step until it is applied
  function turnTo(angle) {
    if (!activeLayer()) return;
    angle = normalAngle(angle);
    if (floating && floating.angle === angle) return;
    if (!floating && angle === 0) return;
    liftFloating();
    floating.angle = angle;
    applyFloating();
    showRotateAngle();
  }
  const turnBy = step => turnTo((floating ? floating.angle : 0) + step);

  // the turned pixels stay as they are, the next turn starts from them
  function applyRotation() {
    commitFloating();
    showOptions();
    queueRender();
  }

  function showRotateAngle() {
    const angle = floating ? floating.angle : 0;
    const slider = $('pxRotateAngle'), value = $('pxRotateAngleValue');
    if (slider && document.activeElement !== slider) slider.value = angle;
    if (value) value.textContent = angle + '\u00b0';
  }

  /* ---------------- scale ---------------- */
  // the selection (no selection: the whole layer) to this many pixels wide and high,
  // always made again from the pixels as they were lifted; one undo step until it is applied
  function scaleToSize(w, h) {
    if (!activeLayer()) return;
    const r = floating || selection || { w: W, h: H };
    w = clamp(Math.round(w), 1, W * 8); h = clamp(Math.round(h), 1, H * 8);
    const sx = w / r.w, sy = h / r.h;
    if (floating && floating.sx === sx && floating.sy === sy) return;
    if (!floating && sx === 1 && sy === 1) return;
    liftFloating();
    floating.sx = sx; floating.sy = sy;
    applyFloating();
    showScaleSize();
  }
  const scaledSize = () => floating ? [Math.round(floating.w * floating.sx), Math.round(floating.h * floating.sy)]
    : selection ? [selection.w, selection.h] : [W, H];
  function scaleBy(k) { const [w, h] = scaledSize(); scaleToSize(w * k, h * k); }
  function scaleReset() { if (floating) scaleToSize(floating.w, floating.h); }

  function showScaleSize() {
    const [w, h] = scaledSize();
    const fw = $('pxScaleW'), fh = $('pxScaleH');
    if (fw && document.activeElement !== fw) fw.value = w;
    if (fh && document.activeElement !== fh) fh.value = h;
    const value = $('pxScaleValue');
    if (value) {
      const r = floating || selection || { w: W, h: H };
      value.textContent = Math.round(w / r.w * 100) + (w * r.h === h * r.w ? '%' : ' x ' + Math.round(h / r.h * 100) + '%');
    }
  }

  /* ---------------- pointer on the picture ---------------- */
  function pixelAt(event) {
    if (event.pen) return event.pen;   // the motion pen: already a pixel
    const rect = canvas.getBoundingClientRect();
    const x = Math.floor((event.clientX - rect.left) / rect.width * W);
    const y = Math.floor((event.clientY - rect.top) / rect.height * H);
    return { x, y, fx: (event.clientX - rect.left) / rect.width * W - 0.5, fy: (event.clientY - rect.top) / rect.height * H - 0.5 };
  }

  function pickColor(x, y, toBack) {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    composite();
    const i = (y * W + x) * 3;
    const c = [rgb[i], rgb[i + 1], rgb[i + 2]];
    if (toBack) back = c; else front = c;
    showColors();
  }

  let timer = null;
  let penButton = 0;   // the button of the stroke begun: 2 draws with the back color

  // the pointer events: a step that began here records the pictures during it (captureSub)
  function pointerDown(event) {
    penButton = event.button;
    const before = pushCount;
    pointerDownBegin(event);
    if (stroke && !stroke.picking && pushCount > before) {
      stroke.snap = undoStack[undoStack.length - 1];
      stroke.t0 = performance.now();
      captureSub(stroke.start, true);
    }
  }

  function pointerMove(event) {
    pointerMoveBegin(event);
    if (stroke && stroke.snap && stroke.id === event.pointerId) captureSub(pixelAt(event));
  }

  function pointerDownBegin(event) {
    if (event.button !== 0 && event.button !== 2) return;
    if (playback) stopPlayback();
    event.preventDefault();
    if (!event.pen) canvas.setPointerCapture(event.pointerId);
    const p = pixelAt(event);
    const useBack = event.button === 2;
    if (event.altKey || tool === 'picker') { pickColor(p.x, p.y, useBack); stroke = { picking: true, back: useBack, id: event.pointerId }; return; }
    const layer = activeLayer();
    if (!layer) return;
    if (tool === 'move') {
      liftFloating();
      stroke = { id: event.pointerId, moving: true, start: p, from: { x: floating.x, y: floating.y } };
      return;
    }
    if (tool === 'rotate' && (selection || floating)) {
      // the angle of the pointer around the middle: dragging turns by as much as the pointer goes around
      const c = pivotOf();
      stroke = { id: event.pointerId, rotating: true, from: floating ? floating.angle : 0, start: Math.atan2(p.fy + 0.5 - c.y, p.fx + 0.5 - c.x) };
      return;
    }
    if (tool === 'text') {
      const drag = () => { stroke = { id: event.pointerId, moving: true, start: p, from: { x: floating.x, y: floating.y } }; };
      if (floating && floating.text && insideFloating(p)) { drag(); focusTextInput(); return; }   // drag the text that is being written, type on
      const writing = !!(floating && floating.text);
      if (writing) commitFloating();   // a click outside the text: done with it
      const hit = textAt(layer, p);
      if (hit >= 0) { if (editText(layer, hit)) drag(); return; }   // a text written before: change it
      if (writing) { showOptions(); return; }
      placeText(p.x, p.y);
      return;
    }
    if (tool === 'scale' && (selection || floating)) {
      // like the corner of the box: dragging right / down makes it bigger
      const [w, h] = scaledSize();
      stroke = { id: event.pointerId, scaling: true, start: p, w0: w, h0: h };
      return;
    }
    commitFloating();
    if (tool === 'select' || tool === 'rotate' || tool === 'scale') {   // Rotate / Scale without a selection: first the rectangle
      stroke = { id: event.pointerId, selecting: true, start: p };
      shapePreview = normalizeRect(p, p);
      queueRender();
      return;
    }
    const color = useBack ? back : front;
    newJitterSeed();
    if (!layer.visible) status('This layer is hidden: switch on its eye to see what you draw.');
    pushUndo();
    editLayer(layer);
    stroke = { id: event.pointerId, layer, color, start: p, last: p, at: p, shift: event.shiftKey, base: layer.data.slice() };
    if (tool === 'line' || tool === 'rect' || tool === 'ellipse') drawShape(p);
    else if (tool === 'spray') {
      if (paintOf('spray') === 'gradient') stroke.put = gradientPainter(color, null);
      sprayTick(); timer = setInterval(() => { sprayTick(); if (stroke) captureSub(stroke.at); }, 40);
    }
    else if (tool === 'distort') {
      stroke.lastF = { x: p.fx, y: p.fy };
      startDistort();
      if (opts.distortMode !== 'push') { distortTick(); timer = setInterval(() => { distortTick(); if (stroke) captureSub(stroke.at); }, 50); }
    } else stamp(p.x, p.y);
    if (tool !== 'eraser' && tool !== 'distort') useColor(color);
  }

  function pointerMoveBegin(event) {
    const p = pixelAt(event);
    const onPicture = p.x >= 0 && p.y >= 0 && p.x < W && p.y < H;
    const before = hover;
    hover = onPicture ? { x: p.x, y: p.y } : null;
    if (!before || !hover || before.x !== hover.x || before.y !== hover.y) {
      $('pxCoords').textContent = hover ? hover.x + ', ' + hover.y : '';
      queueRender();
    }
    if (!stroke || stroke.id !== event.pointerId) return;
    if (stroke.picking) { pickColor(p.x, p.y, stroke.back); return; }
    if (stroke.moving) {
      const nx = stroke.from.x + p.x - stroke.start.x, ny = stroke.from.y + p.y - stroke.start.y;
      if (nx !== floating.x || ny !== floating.y) { floating.x = nx; floating.y = ny; applyFloating(); }
      return;
    }
    if (stroke.rotating) {
      const c = pivotOf();
      const now = Math.atan2(p.fy + 0.5 - c.y, p.fx + 0.5 - c.x);
      let angle = stroke.from + (now - stroke.start) * 180 / Math.PI;
      if (event.shiftKey) angle = Math.round(angle / 15) * 15;
      turnTo(angle);
      return;
    }
    if (stroke.scaling) {
      let w = Math.max(1, stroke.w0 + p.x - stroke.start.x), h = Math.max(1, stroke.h0 + p.y - stroke.start.y);
      if (event.shiftKey) { const k = Math.max(w / stroke.w0, h / stroke.h0); w = stroke.w0 * k; h = stroke.h0 * k; }
      scaleToSize(w, h);
      return;
    }
    if (stroke.selecting) {
      shapePreview = normalizeRect(stroke.start, p);
      queueRender();
      return;
    }
    stroke.shift = event.shiftKey;
    if (tool === 'line' || tool === 'rect' || tool === 'ellipse') { drawShape(p); return; }
    if (tool === 'distort') {
      if (opts.distortMode === 'push') {
        // in steps of at most one pixel, so a fast move does not tear the picture
        let fx = stroke.lastF.x, fy = stroke.lastF.y;
        const dx = p.fx - fx, dy = p.fy - fy, steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)));
        for (let s = 1; s <= steps; s++) {
          const nx = stroke.lastF.x + dx * s / steps, ny = stroke.lastF.y + dy * s / steps;
          distortAt(nx, ny, nx - fx, ny - fy);
          fx = nx; fy = ny;
        }
      }
      stroke.lastF = { x: p.fx, y: p.fy };
      stroke.at = p;
      return;
    }
    if (p.x === stroke.last.x && p.y === stroke.last.y) return;
    if (tool === 'spray') { stroke.at = p; stroke.last = p; return; }
    walk(stroke.last.x, stroke.last.y, p.x, p.y, stamp);
    stroke.last = p;
    stroke.at = p;
  }

  function pointerUp(event) {
    if (!stroke || stroke.id !== event.pointerId) return;
    clearInterval(timer);
    timer = null;
    if (stroke.snap) captureSub(stroke.at || stroke.start, true);
    if (stroke.selecting) {
      const p = pixelAt(event);
      const rect = normalizeRect(stroke.start, p);
      shapePreview = null;
      // a click without dragging: no selection
      setSelection(p.x === stroke.start.x && p.y === stroke.start.y ? null : rect);
    }
    if (stroke.rotating || stroke.scaling) showOptions();
    stroke = null;
    queueRender();
    renderLayers();
  }

  /* ---------------- layers ---------------- */
  function addLayer() {
    if (layers.length >= MAX_LAYERS) { status(tr('At most {0} layers.', MAX_LAYERS)); return false; }
    commitFloating();
    pushUndo('Add layer');
    layers.splice(active + 1, 0, makeLayer(tr('Layer {0}', nextLayerId)));
    active++;
    changedAll();
    renderLayers();
    return true;
  }

  function duplicateLayer() {
    if (layers.length >= MAX_LAYERS) { status(tr('At most {0} layers.', MAX_LAYERS)); return; }
    commitFloating();
    pushUndo('Duplicate layer');
    const from = activeLayer();
    const copy = Object.assign(makeLayer(from.name + ' copy', from.data.slice()), { visible: from.visible, opacity: from.opacity, texts: from.texts || [], adjust: Object.assign({}, NEUTRAL_ADJUST, from.adjust) });
    layers.splice(active + 1, 0, copy);
    active++;
    changedAll();
    renderLayers();
  }

  /* "Last -> layer": the last step on this layer and every step that ended up
     to opts.lastSeconds before it go to a new layer above it; the layer gets
     back what it had before them (erased pixels stay erased: an empty pixel
     cannot be moved). The steps come from the undo snapshots.
     The new layer remembers its steps (layer.steps, oldest first, never changed
     in place: undo keeps the layer objects as they were), so Ctrl + Shift + Z on
     it takes away the oldest one again (lastStepOff). Per step: the pixels it
     changed, their colors before and after. */
  function stepsOfLayer(layer, seconds) {
    const steps = [];
    let lastEnd = 0;
    for (let j = undoStack.length - 1; j >= 0; j--) {
      const snap = undoStack[j];
      const before = snap.layers.find(l => l.id === layer.id);
      if (!before || before.data.length !== layer.data.length) break;   // the layer was not there yet / another size
      const next = j + 1 < undoStack.length ? undoStack[j + 1].layers.find(l => l.id === layer.id) : layer;
      const after = next ? next.data : null;
      if (!after || after === before.data) continue;   // this step did not draw on the layer
      if (!lastEnd) lastEnd = snap.end;
      else if (snap.end < lastEnd - seconds * 1000) break;
      steps.unshift({ before: before.data, after });
    }
    return steps;
  }

  function lastChangeToLayer() {
    commitFloating();
    const layer = activeLayer();
    if (!layer) return;
    if (layers.length >= MAX_LAYERS) { status(tr('At most {0} layers.', MAX_LAYERS)); return; }
    const found = stepsOfLayer(layer, opts.lastSeconds);
    if (!found.length) { status('Nothing was drawn on this layer lately.'); return; }
    const now = layer.data, first = found[0].before;
    // per step only what it changed (small, and no whole arrays kept)
    const steps = found.map(({ before, after }) => {
      const where = [];
      for (let p = 0, i = 0; i < after.length; p++, i += 4) {
        if (after[i] !== before[i] || after[i + 1] !== before[i + 1] || after[i + 2] !== before[i + 2] || after[i + 3] !== before[i + 3]) where.push(p);
      }
      const pick = data => { const out = new Uint8ClampedArray(where.length * 4); where.forEach((p, k) => out.set(data.subarray(p * 4, p * 4 + 4), k * 4)); return out; };
      return { where: Uint32Array.from(where), before: pick(before), after: pick(after) };
    }).filter(step => step.where.length);
    const moved = newData(), kept = now.slice();
    let count = 0;
    for (let i = 0; i < now.length; i += 4) {
      if (now[i + 3] === 0) continue;
      if (now[i] === first[i] && now[i + 1] === first[i + 1] && now[i + 2] === first[i + 2] && now[i + 3] === first[i + 3]) continue;
      moved.set(now.subarray(i, i + 4), i);
      kept.set(first.subarray(i, i + 4), i);
      count++;
    }
    if (!count) { status('The last steps only erased pixels: nothing to move.'); return; }
    pushUndo('Last steps to a layer');
    layer.data = kept;
    const buffer = makeLayer(tr('{0} (last)', layer.name), moved);
    buffer.steps = { from: layer.id, list: steps };
    layers.splice(active + 1, 0, buffer);
    active++;
    changedAll();
    renderLayers();
    status(tr(steps.length === 1 ? '{0} step ({1} pixels) on a layer of their own now.' : '{0} steps ({1} pixels) on a layer of their own now.', steps.length, count)
      + (steps.length > 1 ? ' ' + tr('Ctrl + Shift + Z takes away the oldest one.') : ''));
  }

  // Ctrl + Shift + Z on a "last" layer: the oldest step still on it goes away
  // (back to the layer it came from, or deleted: opts.lastRemove)
  function lastStepOff() {
    commitFloating();
    const layer = activeLayer();
    const info = layer && layer.steps;
    if (!info || !info.list.length) return false;
    const [step, ...rest] = info.list;
    const later = new Set();
    for (const s of rest) for (const p of s.where) later.add(p);
    const source = opts.lastRemove === 'back' ? layers.find(l => l.id === info.from) : null;
    pushUndo('Take the oldest step off');
    const data = editLayer(layer);
    const sourceData = source ? editLayer(source) : null;
    let gone = 0;
    step.where.forEach((p, k) => {
      const i = p * 4, a = step.after.subarray(k * 4, k * 4 + 4), b = step.before.subarray(k * 4, k * 4 + 4);
      if (sourceData && sourceData[i] === b[0] && sourceData[i + 1] === b[1] && sourceData[i + 2] === b[2] && sourceData[i + 3] === b[3]) {
        sourceData.set(a, i);   // the layer it came from has it again (unless it was drawn on since)
      }
      // off this layer, unless a later step drew there or it was drawn on since
      if (!later.has(p) && data[i] === a[0] && data[i + 1] === a[1] && data[i + 2] === a[2] && data[i + 3] === a[3]) {
        data[i] = data[i + 1] = data[i + 2] = data[i + 3] = 0;
        gone++;
      }
    });
    layer.steps = { from: info.from, list: rest };
    changedAll();
    renderLayers();
    const where = source ? tr('back on "{0}"', source.name) : tr(opts.lastRemove === 'back' ? 'deleted (its layer is gone)' : 'deleted');
    status(tr('The oldest step is {0} ({1} pixels).', where, gone) + ' ' + (rest.length ? tr('{0} left on this layer.', rest.length) : tr('No more steps on this layer.')));
    return true;
  }

  function deleteLayer() {
    commitFloating();
    pushUndo('Delete layer');
    if (layers.length === 1) { layers[0] = makeLayer(tr('Layer {0}', nextLayerId)); }
    else { layers.splice(active, 1); active = clamp(active, 0, layers.length - 1); }
    changedAll();
    renderLayers();
  }

  function moveLayerTo(from, to) {
    if (from === to || to < 0 || to >= layers.length) return;
    commitFloating();
    pushUndo('Move layer');
    const [moved] = layers.splice(from, 1);
    layers.splice(to, 0, moved);
    active = to;
    changedAll();
    renderLayers();
  }

  // the grip at the left of a layer: drag it up or down the list
  function startLayerDrag(event, from) {
    event.preventDefault();
    event.stopPropagation();
    const list = $('pxLayers');
    const rows = Array.from(list.querySelectorAll('.px-layer'));
    const grip = event.currentTarget;
    grip.setPointerCapture(event.pointerId);
    rows[rows.length - 1 - from].classList.add('dragging');
    let target = from;
    const mark = () => rows.forEach((r, k) => r.classList.toggle('drop-target', rows.length - 1 - k === target && target !== from));
    const move = e => {
      target = from;
      for (let k = 0; k < rows.length; k++) {
        const box = rows[k].getBoundingClientRect();
        if (e.clientY >= box.top && e.clientY < box.bottom) { target = rows.length - 1 - k; break; }
        if (k === 0 && e.clientY < box.top) target = rows.length - 1;
        if (k === rows.length - 1 && e.clientY >= box.bottom) target = 0;
      }
      mark();
    };
    const end = e => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', end);
      grip.removeEventListener('pointercancel', end);
      rows.forEach(r => r.classList.remove('dragging', 'drop-target'));
      if (e.type === 'pointerup') moveLayerTo(from, target);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
  }

  // this layer into the one under it, with its opacity
  function mergeDown() {
    if (active === 0) { status('There is no layer under this one.'); return; }
    commitFloating();
    pushUndo('Merge layer down');
    const top = layers[active], under = layers[active - 1];
    const data = adjustedData(under).slice();   // both with their image settings: the merged layer looks the same, without them
    const topData = adjustedData(top);
    const o = top.visible ? top.opacity / 100 : 0;
    for (let i = 0; i < W * H * 4; i += 4) {
      const sa = topData[i + 3] / 255 * o;
      if (sa <= 0) continue;
      const da = data[i + 3] / 255;
      const oa = sa + da * (1 - sa);
      for (let c = 0; c < 3; c++) {
        const d = data[i + c], s = topData[i + c];
        data[i + c] = (s * sa + d * da * (1 - sa)) / oa;
      }
      data[i + 3] = oa * 255;
    }
    under.data = data;
    under.adjust = Object.assign({}, NEUTRAL_ADJUST);
    layers.splice(active, 1);
    active--;
    changedAll();
    renderLayers();
  }

  function selectLayer(index) {
    if (index === active) return;
    commitFloating();
    active = index;
    renderLayers();
  }

  let thumbsStale = true;
  function renderThumbs() {
    thumbsStale = false;
    for (const thumb of document.querySelectorAll('#pxLayers canvas')) {
      const layer = layers.find(l => l.id === Number(thumb.dataset.id));
      if (!layer) continue;
      if (thumb.width !== W || thumb.height !== H) { thumb.width = W; thumb.height = H; }
      thumb.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(layer.data), W, H), 0, 0);
    }
  }

  let layerEditing = null;   // id of the layer whose settings are open (double click)
  let adjustUndoFor = null;  // a slider drag is one undo step

  // new image settings of a layer: a new object (the undo snapshots keep the old one)
  function setAdjust(layer, change, undoStep) {
    if (undoStep || adjustUndoFor !== layer.id) { commitFloating(); pushUndo('Layer image settings'); adjustUndoFor = undoStep ? null : layer.id; }
    layer.adjust = Object.assign({}, NEUTRAL_ADJUST, layer.adjust, change);
    changedAll();
    if (undoStep) renderLayers();
  }

  // under the layer, after a double click: its name and its image settings
  function layerEditor(layer) {
    const box = element('div', 'px-layer-editor');
    box.addEventListener('click', e => e.stopPropagation());
    box.addEventListener('dblclick', e => e.stopPropagation());
    const nameRow = element('div', 'dropdown-container');
    const nameLabel = element('span', 'slider-label');
    nameLabel.textContent = tr('Name');
    const nameInput = document.createElement('input');
    nameInput.type = 'text'; nameInput.maxLength = 40; nameInput.value = layer.name; nameInput.spellcheck = false;
    nameInput.addEventListener('change', () => {
      const v = nameInput.value.trim().slice(0, 40);
      if (!v || v === layer.name) { nameInput.value = layer.name; return; }
      pushUndo('Layer name');
      layer.name = v;
      renderLayers();
      queueAutosave();
    });
    nameInput.addEventListener('keydown', e => { if (e.key === 'Enter') nameInput.blur(); });
    nameRow.append(nameLabel, nameInput);
    box.appendChild(nameRow);

    const a = Object.assign({}, NEUTRAL_ADJUST, layer.adjust);
    const onRow = element('label', 'px-check px-option-check');
    onRow.title = tr('All image settings of this layer on / off at once (the values stay)');
    const on = document.createElement('input');
    on.type = 'checkbox'; on.checked = a.on;
    on.addEventListener('change', () => setAdjust(layer, { on: on.checked }, true));
    onRow.append(on, document.createTextNode(' ' + tr('image settings')));
    box.appendChild(onRow);

    const slider = (key, label, format) => {
      const row = element('div', 'slider-container');
      const name = element('span', 'slider-label');
      name.textContent = tr(label);
      const input = document.createElement('input');
      input.type = 'range'; input.min = ADJUST_RANGES[key][0]; input.max = ADJUST_RANGES[key][1]; input.value = a[key];
      const value = element('span', 'slider-value');
      value.textContent = format(a[key]);
      input.addEventListener('input', () => { value.textContent = format(Number(input.value)); setAdjust(layer, { [key]: Number(input.value), on: true }, false); on.checked = true; });
      input.addEventListener('change', () => { adjustUndoFor = null; renderLayers(); });
      // double click on a slider: back to neutral
      input.addEventListener('dblclick', () => { input.value = NEUTRAL_ADJUST[key]; value.textContent = format(NEUTRAL_ADJUST[key]); setAdjust(layer, { [key]: NEUTRAL_ADJUST[key] }, true); });
      input.title = tr('Double click: back to {0}', format(NEUTRAL_ADJUST[key]));
      row.append(name, input, value);
      box.appendChild(row);
    };
    const signed = v => (v > 0 ? '+' : '') + v;
    slider('brightness', 'Brightness', signed);
    slider('contrast', 'Contrast', signed);
    slider('saturation', 'Saturation', signed);
    slider('hue', 'Hue', v => signed(v) + '°');
    const invRow = element('label', 'px-check px-option-check');
    const inv = document.createElement('input');
    inv.type = 'checkbox'; inv.checked = a.invert;
    inv.addEventListener('change', () => { on.checked = true; setAdjust(layer, { invert: inv.checked, on: true }, true); });
    invRow.append(inv, document.createTextNode(' ' + tr('invert')));
    box.appendChild(invRow);
    box.appendChild(buttonRow([
      ['reset', 'All image settings of this layer back to neutral', () => setAdjust(layer, Object.assign({}, NEUTRAL_ADJUST), true), adjustIsNeutral(a)],
      ['close', 'Close (or double click the layer again)', () => { layerEditing = null; renderLayers(); }, false],
    ]));
    return box;
  }

  function renderLayers() {
    const list = $('pxLayers');
    list.textContent = '';
    for (let i = layers.length - 1; i >= 0; i--) {
      const layer = layers[i];
      const row = element('div', 'px-layer' + (i === active ? ' active' : '') + (layer.visible ? '' : ' hidden-layer'));
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', i === active ? 'true' : 'false');
      const grip = element('span', 'px-grip', '&#8942;&#8942;');
      grip.title = tr('Drag to move the layer up or down');
      grip.addEventListener('pointerdown', e => startLayerDrag(e, i));
      grip.addEventListener('click', e => e.stopPropagation());
      const eye = element('button', 'px-eye', layer.visible ? '&#9673;' : '&#9675;');
      eye.type = 'button';
      eye.title = tr(layer.visible ? 'Hide the layer' : 'Show the layer');
      eye.setAttribute('aria-label', eye.title);
      eye.addEventListener('click', e => {
        e.stopPropagation();
        commitFloating();
        pushUndo('Layer visibility');
        layer.visible = !layer.visible;
        changedAll();
        renderLayers();
      });
      const thumb = document.createElement('canvas');
      thumb.className = 'px-thumb';
      thumb.dataset.id = layer.id;
      thumb.style.aspectRatio = W + ' / ' + H;
      const name = element('span', 'px-layer-name');
      name.textContent = layer.name;
      name.title = tr('Double click: rename');
      const info = element('span', 'px-layer-info');
      info.textContent = (layer.opacity < 100 ? layer.opacity + '%' : '');
      // the quick on/off box of the image settings (only when the layer has some)
      const fx = element('label', 'px-layer-fx');
      if (layer.adjust && !adjustIsNeutral(layer.adjust)) {
        fx.title = tr('Image settings of this layer on / off (double click the layer to change them)');
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = layer.adjust.on;
        box.addEventListener('click', e => e.stopPropagation());
        box.addEventListener('change', () => setAdjust(layer, { on: box.checked }, true));
        fx.append(box, document.createTextNode('fx'));
      }
      row.append(grip, eye, thumb, name, info, fx);
      row.addEventListener('click', () => selectLayer(i));
      row.addEventListener('dblclick', e => {
        if (e.target.closest('input, button')) return;
        layerEditing = layerEditing === layer.id ? null : layer.id;
        selectLayer(i);
        renderLayers();
      });
      list.appendChild(row);
      if (layerEditing === layer.id) list.appendChild(layerEditor(layer));
    }
    const layer = activeLayer();
    $('pxOpacity').value = layer.opacity;
    $('pxOpacityValue').textContent = layer.opacity + '%';
    $('pxLayerMerge').disabled = active <= 0;
    $('pxLayerAdd').disabled = $('pxLayerDup').disabled = layers.length >= MAX_LAYERS;
    $('pxLayerLast').disabled = layers.length >= MAX_LAYERS || !undoStack.length;
    renderThumbs();
    showFileName();
  }

  /* ---------------- colors ---------------- */
  function showColors() {
    // lifted text that is still being written takes the new front color
    if (floating && floating.text && tool === 'text' && toHex(floating.text.color) !== toHex(front)) { floating.text.color = front.slice(); updateText(); }
    $('pxFront').value = toHex(front);
    $('pxBack').value = toHex(back);
    $('pxFrontSwatch').style.background = toHex(front);
    $('pxBackSwatch').style.background = toHex(back);
    if (document.activeElement !== $('pxHex')) $('pxHex').value = toHex(front);
  }

  function useColor(color) {
    const hex = toHex(color);
    recentColors = [hex].concat(recentColors.filter(c => c !== hex)).slice(0, 12);
    renderRecent();
  }

  function swatch(hex, title) {
    const b = element('button', 'px-swatch');
    b.type = 'button';
    b.style.background = hex;
    b.title = (title ? title + ' ' : '') + hex + ' ' + tr('(right click: back color)');
    b.setAttribute('aria-label', b.title);
    b.addEventListener('click', () => { front = fromHex(hex); showColors(); });
    b.addEventListener('contextmenu', e => { e.preventDefault(); back = fromHex(hex); showColors(); });
    return b;
  }

  // the base colors
  function renderPalette() {
    const box = $('pxPalette');
    box.textContent = '';
    BASE_PALETTE.forEach((hex, i) => box.appendChild(swatch(hex, i < 10 ? tr('key {0}:', (i + 1) % 10) : '')));
  }

  function renderRecent() {
    const box = $('pxRecent');
    box.textContent = '';
    for (const hex of recentColors) box.appendChild(swatch(hex, tr('used:')));
  }

  /* ---------------- tools and their options ---------------- */
  function buildTools() {
    const box = $('pxTools');
    for (const t of TOOLS) {
      if (t.inColorBox) continue;   // its button is in the color box (#pxPick)
      const b = element('button', 'px-tool');
      b.type = 'button';
      b.dataset.tool = t.id;
      b.title = tr(t.hint) + ' (' + t.key.toUpperCase() + ')';
      b.setAttribute('aria-label', tr(t.name));
      const glyph = element('span', 'px-tool-glyph', iconSvg(t.icon));
      const label = element('span', 'px-tool-label');
      label.textContent = tr(t.name);
      b.append(glyph, label);
      b.addEventListener('click', () => setTool(t.id));
      box.appendChild(b);
    }
  }

  function setTool(id) {
    if (!TOOLS.some(t => t.id === id)) return;
    if (id !== tool && floating && floating.text) commitFloating();   // the text is done, not selected any more
    tool = id;
    opts.size = clamp(Number(opts.sizes[id]) || 1, 1, MAX_SIZE);
    for (const b of document.querySelectorAll('.px-tool')) {
      b.classList.toggle('active', b.dataset.tool === id);
      b.setAttribute('aria-pressed', b.dataset.tool === id ? 'true' : 'false');
    }
    $('pxPick').classList.toggle('active', id === 'picker');
    $('pxPick').setAttribute('aria-pressed', id === 'picker' ? 'true' : 'false');
    $('pxToolName').textContent = tr(TOOLS.find(t => t.id === id).name);
    canvas.dataset.tool = id;
    showOptions();
    queueRender();
    saveOptions();
  }

  function rangeOption(key, label, min, max, step, format) {
    const row = element('div', 'slider-container');
    const name = element('span', 'slider-label');
    name.textContent = tr(label);
    const input = document.createElement('input');
    input.type = 'range'; input.min = min; input.max = max; input.step = step; input.value = opts[key];
    const value = element('span', 'slider-value');
    value.textContent = format(opts[key]);
    input.addEventListener('input', () => { opts[key] = Number(input.value); if (key === 'size') opts.sizes[tool] = opts.size; value.textContent = format(opts[key]); queueRender(); saveOptions(); optionChanged(key); });
    // options that show more options: drawn again when the slider is let go
    if (key === 'gradSteps') input.addEventListener('change', showOptions);
    row.append(name, input, value);
    return row;
  }

  // Vary (per tool): +- percent of saturation and brightness, 0 = off
  function jitterOption() {
    const wrap = element('div', 'px-jitter');
    const amount = () => (opts.jitters && opts.jitters[tool]) || 0;
    const set = v => {
      opts.jitters = Object.assign({}, opts.jitters, { [tool]: v });
      saveOptions();
      if (tool === 'text') updateText();
    };
    const check = element('label', 'px-check px-option-check');
    const on = document.createElement('input');
    on.type = 'checkbox';
    on.checked = amount() > 0;
    check.append(on, document.createTextNode(' ' + tr('vary the color a little')));
    check.title = tr('Every pixel a little lighter or darker, more or less saturated: a solid area looks less flat');
    wrap.appendChild(check);
    const row = element('div', 'slider-container');
    const name = element('span', 'slider-label');
    name.textContent = tr('Vary');
    const input = document.createElement('input');
    input.type = 'range'; input.min = 1; input.max = 20; input.step = 1; input.value = amount() || 5;
    const value = element('span', 'slider-value');
    const format = v => '\u00b1' + v + '%';
    value.textContent = format(input.value);
    input.title = tr('How much saturation and brightness may change, up and down');
    input.addEventListener('input', () => { value.textContent = format(input.value); set(Number(input.value)); on.checked = true; row.hidden = false; });
    row.append(name, input, value);
    row.hidden = !on.checked;
    on.addEventListener('change', () => { row.hidden = !on.checked; set(on.checked ? Number(input.value) : 0); });
    wrap.appendChild(row);
    return wrap;
  }

  function checkOption(key, label, title) {
    const row = element('label', 'px-check px-option-check');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = !!opts[key];
    input.addEventListener('change', () => {
      opts[key] = input.checked;
      saveOptions();
      if (key === 'particleRandom') showOptions();   // the label of the particle size
      if (key === 'gradDither' && tool === 'text') updateText();
      if (floating && (key === 'wrap' || key === 'rotateSmooth')) applyFloating();   // lifted pixels: drawn again with it
    });
    row.append(input, document.createTextNode(' ' + tr(label)));
    if (title) row.title = tr(title);
    return row;
  }

  function selectOption(key, label, choices) {
    const row = element('div', 'dropdown-container');
    const name = element('span', 'slider-label');
    name.textContent = tr(label);
    const select = document.createElement('select');
    for (const [value, text] of choices) select.add(new Option(tr(text), value));
    select.value = opts[key];
    select.addEventListener('change', () => { if (key === 'paint') return; opts[key] = select.value; queueRender(); saveOptions(); optionChanged(key); });
    row.append(name, select);
    return row;
  }

  function buttonRow(buttons) {
    const row = element('div', 'px-option-buttons');
    for (const [label, title, action, disabled] of buttons) {
      const b = element('button', 'btn-io btn-sm');
      b.type = 'button';
      b.textContent = tr(label);
      b.title = tr(title);
      b.disabled = !!disabled;
      b.addEventListener('click', action);
      row.appendChild(b);
    }
    return row;
  }

  function note(text) {
    const p = element('p', 'px-option-note');
    p.textContent = tr(text);
    return p;
  }

  function showOptions() {
    const box = $('pxOptions');
    box.textContent = '';
    for (const key of TOOL_OPTIONS[tool] || []) {
      if (key === 'wrap' && tool === 'rotate' && (floating ? !floating.whole : selection)) continue;   // only the whole layer wraps
      if (key === 'size') box.appendChild(rangeOption('size', 'Size', 1, MAX_SIZE, 1, v => v + ' px'));
      else if (key === 'radius') box.appendChild(rangeOption('radius', 'Radius', 2, MAX_SIZE, 1, v => v + ' px'));
      else if (key === 'sprayRadius') box.appendChild(rangeOption('sprayRadius', 'Radius', 1, Math.max(W, H), 1, v => v + ' px'));
      else if (key === 'particle') box.appendChild(rangeOption('particle', opts.particleRandom ? 'Particles up to' : 'Particles', 1, MAX_SIZE, 1, v => v + ' px'));
      else if (key === 'particleRandom') box.appendChild(checkOption('particleRandom', 'random particle size', 'Every particle gets a size from 1 px up to the particle size above'));
      else if (key === 'paint') {
        const row = selectOption('paint', 'Paint', [['solid', 'Solid color'], ['gradient', 'Gradient']]);
        const select = row.querySelector('select');
        select.value = paintOf(tool);
        select.addEventListener('change', e => {   // per tool, in opts.paints (the shared handler set opts.paint first: not used)
          e.stopImmediatePropagation();
          opts.paints[tool] = select.value;
          saveOptions();
          if (tool === 'text') updateText();
          showOptions();
        });
        box.appendChild(row);
        if (paintOf(tool) === 'gradient') {
          box.appendChild(note(tool === 'line' ? 'From the color you draw with at the start of the line to the other one at its end.'
            : tool === 'spray' ? 'The color you draw with in the middle of the spray, the other one at its edge.'
            : 'Over the box of the text: linear top to bottom, the others from its middle.'));
          if (tool !== 'spray') box.appendChild(selectOption('gradType', 'Type', [['linear', 'Linear'], ['reflected', 'Reflected'], ['radial', 'Radial'],
            ['diamond', 'Diamond'], ['angle', 'Angle (around)']]));
          box.appendChild(selectOption('gradTo', 'To', [['back', 'the other color'], ['transparent', 'nothing (see through)']]));
          box.appendChild(rangeOption('gradSteps', 'Steps', 1, 16, 1, v => v < 2 ? tr('smooth') : tr('{0} colors', v)));
          if (opts.gradSteps >= 2) box.appendChild(checkOption('gradDither', 'dither between the steps', 'A pattern of pixels where one step goes over into the next'));
        }
      } else if (key === 'jitter') {
        if (paintOf(tool) !== 'gradient') box.appendChild(jitterOption());
      } else if (key === 'shape') box.appendChild(selectOption('shape', 'Shape', [['square', 'Square'], ['round', 'Round']]));
      else if (key === 'flow') box.appendChild(rangeOption('flow', 'Flow', 1, 12, 1, v => String(v)));
      else if (key === 'filled') box.appendChild(checkOption('filled', 'filled', 'Fill the shape with the color'));
      else if (key === 'gradType') {
        box.appendChild(selectOption('gradType', 'Type', [['linear', 'Linear'], ['reflected', 'Reflected'], ['radial', 'Radial'],
          ['diamond', 'Diamond'], ['angle', 'Angle (around)']]));
      } else if (key === 'gradTo') box.appendChild(selectOption('gradTo', 'To', [['back', 'the other color'], ['transparent', 'nothing (see through)']]));
      else if (key === 'gradSteps') box.appendChild(rangeOption('gradSteps', 'Steps', 1, 16, 1, v => v < 2 ? tr('smooth') : tr('{0} colors', v)));
      else if (key === 'gradDither') {
        if (opts.gradSteps >= 2) box.appendChild(checkOption('gradDither', 'dither between the steps', 'A pattern of pixels where one step goes over into the next'));
      } else if (key === 'strength') box.appendChild(rangeOption('strength', 'Strength', 10, 100, 5, v => v + '%'));
      else if (key === 'distortMode') {
        box.appendChild(selectOption('distortMode', 'Mode', [['push', 'Push (smudge)'], ['twirl', 'Twirl right'], ['twirlLeft', 'Twirl left'],
          ['bulge', 'Bulge'], ['pinch', 'Pinch'], ['scatter', 'Scatter']]));
      } else if (key === 'wrap') box.appendChild(checkOption('wrap', 'wrap around the edges', 'Moving the whole layer: what leaves on one side comes back on the other'));
      else if (key === 'moveNote') box.appendChild(note(selection ? 'Drag moves the selected pixels. Arrow keys: one pixel.' : 'No selection: drag moves the whole layer. Arrow keys: one pixel.'));
      else if (key === 'rotateSmooth') box.appendChild(checkOption('rotateSmooth', 'smooth (mixes colors)',
        'Off: every pixel keeps a color of the drawing (sharp pixel art). On: in-between colors and soft edges'));
      else if (key === 'textFont') {
        if (window.PIXEL_FONTS) {
          if (!window.PIXEL_FONTS.some(f => f.name === opts.textFont)) opts.textFont = window.PIXEL_FONTS[0].name;
          box.appendChild(selectOption('textFont', 'Font', window.PIXEL_FONTS.map(f => [f.name, (f.label || f.name) + ' (' + f.lineHeight + ' px)'])));
        } else {
          box.appendChild(note(fontsFailed ? 'The fonts could not be loaded from the board.' : 'Loading the fonts ...'));
          if (!fontsFailed) loadFonts().then(() => { if (tool === 'text') showOptions(); }, () => { if (tool === 'text') showOptions(); });
        }
      } else if (key === 'textScale') box.appendChild(rangeOption('textScale', 'Size', 1, 8, 1, v => v + 'x'));
      else if (key === 'textSpacing') box.appendChild(rangeOption('textSpacing', 'Spacing', -1, 4, 1, v => (v > 0 ? '+' : '') + v + ' px'));
      else if (key === 'textAlign') box.appendChild(selectOption('textAlign', 'Lines', [['left', 'Left'], ['center', 'Centered'], ['right', 'Right']]));
      else if (key === 'textActions') {
        const live = !!(floating && floating.text);
        const textNote = note('');
        textNote.id = 'pxTextNote';
        box.appendChild(textNote);
        showTextNote();
        box.appendChild(buttonRow([
          ['apply', 'Keep the text where it is (Enter)', () => { commitFloating(); setSelection(null); showOptions(); }, !live],
        ]));
      } else if (key === 'scaleActions') {
        const r = floating || selection;
        box.appendChild(note(r
          ? tr('Scaling {0}. Drag on the picture: right / down = bigger, Shift keeps the proportions. Enter applies.', r.whole ? tr('the whole layer') : tr('{0} x {1} pixels', r.w, r.h))
          : 'Drag a rectangle over the picture, then drag again to scale it. Without a selection the buttons scale the whole layer.'));
        const row = element('div', 'slider-container');
        const name = element('span', 'slider-label');
        name.textContent = tr('Size');
        const size = element('span', 'px-scale-size');
        const field = (id, title) => {
          const input = document.createElement('input');
          input.type = 'number'; input.min = 1; input.max = 2048; input.id = id; input.title = tr(title);
          input.className = 'px-scale-field';
          input.addEventListener('change', () => {
            const w = Number($('pxScaleW').value), h = Number($('pxScaleH').value);
            if (w > 0 && h > 0) scaleToSize(w, h);
            showOptions();
          });
          return input;
        };
        size.append(field('pxScaleW', 'Width in pixels'), document.createTextNode(' x '), field('pxScaleH', 'Height in pixels'));
        const value = element('span', 'slider-value');
        value.id = 'pxScaleValue';
        row.append(name, size, value);
        box.appendChild(row);
        const scaled = !!(floating && (floating.sx !== 1 || floating.sy !== 1));
        box.appendChild(buttonRow([
          ['50%', 'Half as big', () => { scaleBy(0.5); showOptions(); }, false],
          ['200%', 'Twice as big', () => { scaleBy(2); showOptions(); }, false],
          ['300%', 'Three times as big', () => { scaleBy(3); showOptions(); }, false],
          ['100%', 'Back to the size it had', () => { scaleReset(); showOptions(); }, !scaled],
          ['apply', 'Keep it like this (Enter); the next scaling starts from here', applyRotation, !floating],
          ['all', 'Select all (Ctrl + A)', selectAll, false],
          ['none', 'Apply and deselect (Esc)', () => setSelection(null), !selection && !floating],
        ]));
        showScaleSize();
      } else if (key === 'rotateActions') {
        const target = floating ? (floating.whole ? tr('the whole layer') : tr('{0} x {1} pixels', floating.w, floating.h))
          : selection ? tr('{0} x {1} pixels', selection.w, selection.h) : null;
        box.appendChild(note(target
          ? tr('Turning {0}. Drag on the picture to turn, Shift: 15 degree steps, arrow keys: 1 degree. Enter applies.', target)
          : 'Drag a rectangle over the picture, then drag again to turn it. Without a selection the buttons turn the whole layer.'));
        const row = element('div', 'slider-container');
        const name = element('span', 'slider-label');
        name.textContent = tr('Angle');
        const input = document.createElement('input');
        input.type = 'range'; input.min = -180; input.max = 180; input.step = 1; input.id = 'pxRotateAngle';
        input.value = floating ? floating.angle : 0;
        input.title = tr('Clockwise, in degrees');
        const value = element('span', 'slider-value');
        value.id = 'pxRotateAngleValue';
        input.addEventListener('input', () => turnTo(Number(input.value)));
        input.addEventListener('change', showOptions);   // the buttons that depend on the angle
        row.append(name, input, value);
        box.appendChild(row);
        const turned = !!(floating && floating.angle);
        box.appendChild(buttonRow([
          ['-90\u00b0', 'Turn left by 90 degrees', () => turnBy(-90), false],
          ['+90\u00b0', 'Turn right by 90 degrees', () => turnBy(90), false],
          ['180\u00b0', 'Turn by 180 degrees', () => turnBy(180), false],
          ['0\u00b0', 'Back to how it was before turning', () => turnTo(0), !turned],
          ['apply', 'Keep it turned like this (Enter); the next turn starts from here', applyRotation, !floating],
          ['all', 'Select all (Ctrl + A)', selectAll, false],
          ['none', 'Apply and deselect (Esc)', () => setSelection(null), !selection && !floating],
        ]));
        showRotateAngle();
      }
      else if (key === 'pickerNote') box.appendChild(note('Click: front color, right click: back color. Alt + click does it with every tool.'));
      else if (key === 'selectActions') {
        box.appendChild(note(selection ? tr('Selected: {0} x {1} at {2}, {3}', selection.w, selection.h, selection.x, selection.y) : 'Drag a rectangle over the picture.'));
        box.appendChild(buttonRow([
          ['cut', 'Cut (Ctrl + X)', cutSelection, !selection],
          ['copy', 'Copy (Ctrl + C)', copySelection, !selection],
          ['paste', 'Paste (Ctrl + V)', () => paste(false), !clipboard],
          ['paste as layer', 'Paste on a new layer (Ctrl + Shift + V)', () => paste(true), !clipboard],
          ['clear', 'Make the selected pixels empty (Delete)', clearSelection, !selection],
          ['to new layer', 'Cut the selection to a new layer', selectionToLayer, !selection],
          ['all', 'Select all (Ctrl + A)', selectAll, false],
          ['none', 'Deselect (Ctrl + D, Esc)', () => setSelection(null), !selection],
        ]));
      }
    }
  }

  function saveOptions() {
    try { localStorage.setItem(STORAGE_KEY + 'Options', JSON.stringify({ opts, tool, front, back, recentColors, zoom: $('pxZoom').value, grid: $('pxGrid').checked })); } catch (e) { /* private window */ }
  }

  function loadOptions() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY + 'Options')); } catch (e) { /* none */ }
    if (!saved) return;
    if (saved.opts) for (const key in opts) if (key !== 'sizes' && typeof saved.opts[key] === typeof opts[key]) opts[key] = saved.opts[key];
    opts.size = clamp(opts.size, 1, MAX_SIZE);
    // sizes per tool. Saved before there were any: the one shared size goes to
    // the other tools, pencil and line start at 1 px
    const sizes = saved.opts && saved.opts.sizes && typeof saved.opts.sizes === 'object' ? saved.opts.sizes : null;
    for (const t of TOOLS) {
      const v = sizes ? sizes[t.id] : (t.id === 'pencil' || t.id === 'line' ? 1 : opts.size);
      if (typeof v === 'number') opts.sizes[t.id] = clamp(Math.round(v), 1, MAX_SIZE);
    }
    opts.radius = clamp(opts.radius, 2, MAX_SIZE);
    // saved before spray had its own radius: the shared one
    if (!saved.opts || typeof saved.opts.sprayRadius !== 'number') opts.sprayRadius = opts.radius;
    opts.sprayRadius = clamp(Math.round(opts.sprayRadius) || 5, 1, 1024);
    opts.particle = clamp(Math.round(opts.particle) || 1, 1, MAX_SIZE);
    opts.paints = Object.assign({ line: 'solid', spray: 'solid', text: 'solid' }, opts.paints && typeof opts.paints === 'object' ? opts.paints : {});
    opts.lastSeconds = clamp(Math.round(opts.lastSeconds) || 0, 0, 600);
    const jitters = {};
    for (const [id, v] of Object.entries(opts.jitters && typeof opts.jitters === 'object' ? opts.jitters : {})) if (typeof v === 'number') jitters[id] = clamp(Math.round(v), 0, 20);
    opts.jitters = Object.assign({ pencil: 0, spray: 0, line: 0, rect: 0, ellipse: 0, fill: 0, text: 0 }, jitters);
    if (Array.isArray(saved.front)) front = saved.front.slice(0, 3);
    if (Array.isArray(saved.back)) back = saved.back.slice(0, 3);
    if (Array.isArray(saved.recentColors)) recentColors = saved.recentColors.filter(c => fromHex(c)).slice(0, 12);
    if (saved.zoom) $('pxZoom').value = saved.zoom;
    if (typeof saved.grid === 'boolean') $('pxGrid').checked = saved.grid;
    if (saved.tool && TOOLS.some(t => t.id === saved.tool)) tool = saved.tool;
  }

  /* ---------------- the drawing as text (file, board, this browser) ----------------
     Every layer's pixels as runs: [count - 1, r, g, b, a] (5 bytes, up to 256 equal
     pixels in a row), base64. Pixel art has long runs, so a drawing stays small. */
  function packPixels(data, n = W * H) {
    const bytes = [];
    let i = 0;
    while (i < n) {
      const a = data[i * 4 + 3];
      const r = a ? data[i * 4] : 0, g = a ? data[i * 4 + 1] : 0, b = a ? data[i * 4 + 2] : 0;
      let run = 1;
      while (run < 256 && i + run < n) {
        const j = (i + run) * 4, ja = data[j + 3];
        if (ja !== a || (a && (data[j] !== r || data[j + 1] !== g || data[j + 2] !== b))) break;
        run++;
      }
      bytes.push(run - 1, r, g, b, a);
      i += run;
    }
    let text = '';
    for (let k = 0; k < bytes.length; k += 0x6000) text += String.fromCharCode.apply(null, bytes.slice(k, k + 0x6000));
    return btoa(text);
  }

  function unpackPixels(text, width, height) {
    const raw = atob(text);
    const data = new Uint8ClampedArray(width * height * 4);
    let p = 0;
    for (let k = 0; k + 4 < raw.length + 0 && p < width * height; k += 5) {
      const run = raw.charCodeAt(k) + 1;
      const r = raw.charCodeAt(k + 1), g = raw.charCodeAt(k + 2), b = raw.charCodeAt(k + 3), a = raw.charCodeAt(k + 4);
      for (let n = 0; n < run && p < width * height; n++, p++) {
        data[p * 4] = r; data[p * 4 + 1] = g; data[p * 4 + 2] = b; data[p * 4 + 3] = a;
      }
    }
    return data;
  }

  // withSteps: the steps of Playback too (a file, the board, this browser; not for "changed since saved")
  function drawingToText(name, withSteps = true) {
    const doc = {
      name: name || fileName || 'Untitled',
      format: 'bright-byte-pixels',
      version: 1,
      width: W,
      height: H,
      active,
      layers: layers.map(l => {
        const out = { name: l.name, visible: l.visible ? 1 : 0, opacity: l.opacity, pixels: packPixels(l.data) };
        if (l.adjust && !(adjustIsNeutral(l.adjust) && l.adjust.on)) out.adjust = Object.assign({}, l.adjust, { on: l.adjust.on ? 1 : 0, invert: l.adjust.invert ? 1 : 0 });
        const texts = textsToSave(l);
        if (texts.length) out.texts = texts;
        return out;
      }),
    };
    // the Playback settings are part of the drawing: it plays the same when opened again
    doc.playback = {
      speed: opts.playSpeed, realtime: opts.playRealtime ? 1 : 0, loop: opts.playLoop ? 1 : 0,
      direction: opts.playDirection, glow: opts.playGlow, auto: opts.playAuto ? 1 : 0,
    };
    // from / to: the part that plays, picture numbers (0 = the first); no value = up to that end.
    // In a file they count the pictures kept in it (below), here those of the page.
    const trim = trimOf();
    if (trim.from) doc.playback.from = trim.from;
    if (trim.to) doc.playback.to = trim.to;
    const text = JSON.stringify(doc);
    if (!withSteps) return text;
    // what is left of the board's limit for one drawing (the oldest steps are left out)
    // at most MAX_STEPS_BYTES (the board's flash is 1.5 MB for everything), and what is
    // left of the board's limit for one drawing; the oldest steps are left out
    const steps = stepsToFile(playbackFrames(), Math.min(MAX_STEPS_BYTES, MAX_DRAWING_BYTES - text.length - 300));
    if (!steps) return text;
    const inFile = trimInFile(trim, steps.kept);
    delete steps.kept;
    delete doc.playback.from; delete doc.playback.to;
    if (inFile.from) doc.playback.from = inFile.from;
    if (inFile.to) doc.playback.to = inFile.to;
    doc.steps = steps;
    return JSON.stringify(doc);
  }

  // the remembered texts, and the one being written (it is not remembered before it is done)
  function textsToSave(layer) {
    const texts = (layer.texts || []).slice();
    if (floating && floating.text && floating.layer === layer) { const rec = textRecord(floating); if (rec) texts.push(rec); }
    return texts.map(r => ({
      x: r.x, y: r.y, value: r.value, font: r.font, scale: r.scale, spacing: r.spacing, align: r.align,
      color: toHex(r.color), angle: r.angle, sx: r.sx, sy: r.sy, seed: r.seed || 1, vary: r.vary || 0,
      box: [r.box.x, r.box.y, r.box.w, r.box.h],
      under: packPixels(r.under, r.box.w * r.box.h), over: packPixels(r.over, r.box.w * r.box.h),
    }));
  }

  // drawings from before texts were remembered have none; a broken one is left out
  function textsFromFile(list) {
    if (!Array.isArray(list)) return [];
    const texts = [];
    for (const t of list.slice(-MAX_TEXTS)) {
      if (!t || !Array.isArray(t.box) || t.box.length !== 4) continue;
      const [bx, by, bw, bh] = t.box.map(v => Math.round(Number(v)));
      if (!(bw > 0 && bh > 0 && bw * bh <= 256 * 1024 && bx >= 0 && by >= 0)) continue;
      const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
      texts.push({
        x: num(t.x, bx), y: num(t.y, by),
        value: String(t.value || ''), font: String(t.font || '5x7'),
        scale: clamp(Math.round(num(t.scale, 1)), 1, 8), spacing: clamp(Math.round(num(t.spacing, 0)), -1, 4),
        align: ['left', 'center', 'right'].includes(t.align) ? t.align : 'left',
        color: fromHex(t.color) || [255, 255, 255], angle: num(t.angle, 0), sx: num(t.sx, 1) || 1, sy: num(t.sy, 1) || 1,
        seed: Math.round(num(t.seed, 1)) || 1, vary: clamp(Math.round(num(t.vary, 0)), 0, 20),   // older drawings: not varied
        box: { x: bx, y: by, w: bw, h: bh },
        under: unpackPixels(String(t.under || ''), bw, bh), over: unpackPixels(String(t.over || ''), bw, bh),
      });
    }
    return texts;
  }

  // a drawing of another size (more or fewer panels): it keeps its top left corner
  function fitData(data, width, height) {
    if (width === W && height === H) return data;
    const out = newData();
    for (let y = 0; y < Math.min(height, H); y++) {
      for (let x = 0; x < Math.min(width, W); x++) {
        const s = (y * width + x) * 4, d = (y * W + x) * 4;
        out[d] = data[s]; out[d + 1] = data[s + 1]; out[d + 2] = data[s + 2]; out[d + 3] = data[s + 3];
      }
    }
    return out;
  }

  // false when it is no drawing of this editor
  function drawingFromObject(doc) {
    if (!doc || doc.format !== 'bright-byte-pixels' || !Array.isArray(doc.layers) || !doc.layers.length) return false;
    const width = clamp(Number(doc.width) || 64, 1, 256), height = clamp(Number(doc.height) || 64, 1, 1024);
    const loaded = [];
    for (const l of doc.layers.slice(0, MAX_LAYERS)) {
      const layer = makeLayer(String(l.name || 'Layer').slice(0, 40), fitData(unpackPixels(String(l.pixels || ''), width, height), width, height));
      layer.visible = l.visible !== 0 && l.visible !== false;
      layer.opacity = clamp(Math.round(Number(l.opacity)), 0, 100);
      if (!Number.isFinite(layer.opacity)) layer.opacity = 100;
      layer.texts = textsFromFile(l.texts);
      layer.adjust = adjustFromFile(l.adjust);   // saved before layers had image settings: neutral
      loaded.push(layer);
    }
    commitFloating();
    stepFrames = stepsFromFile(doc.steps);   // saved before steps were kept: none (Playback starts from here)
    setTrimFromFile(doc.playback);
    playbackFromFile(doc.playback);
    layers = loaded;
    active = clamp(Number(doc.active) || 0, 0, layers.length - 1);
    selection = null;
    changedAll();
    renderLayers();
    return true;
  }

  // Playback settings saved with the drawing. Saved before: the settings stay as they are,
  // and the board does not play it on startup (missing values: speed 4, as drawn, no loop, forward, no afterglow, no auto start)
  function playbackFromFile(pb) {
    if (playback) stopPlayback();
    if (!pb || typeof pb !== 'object') { opts.playAuto = false; }
    else {
      const num = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d);
      opts.playSpeed = clamp(Math.round(num(pb.speed, 4)), 1, 30);
      opts.playRealtime = pb.realtime === undefined ? true : !!Number(pb.realtime);
      opts.playLoop = !!Number(pb.loop || 0);
      opts.playDirection = ['forward', 'backward', 'pingpong'].includes(pb.direction) ? pb.direction : 'forward';
      opts.playGlow = clamp(Math.round(num(pb.glow, 0)), 0, 50);
      opts.playAuto = !!Number(pb.auto || 0);
    }
    if ($('pxPlaySpeed')) { showPlaybackControls(); showPlayback(); }
  }

  function newDrawing() {
    stepFrames = [];
    layers = [makeLayer(tr('Layer {0}', 1))];
    active = 0;
    selection = null;
    floating = null;
    showTrim();
  }

  // the board has another number of panels than the drawing: same width, other height
  function setSize(width, height) {
    if (width === W && height === H) return;
    const oldW = W, oldH = H;
    if (playback) stopPlayback();
    // the steps of the undo stack go, Playback keeps their pictures (cut or extended too)
    const steps = playbackFrames(), trim = trimOf();
    steps.pop();   // the drawing as it is now: comes from the layers
    W = width; H = height;
    // cut off panels can make pictures equal: they go here, and from / to move along
    const fitted = [], kept = [];
    steps.forEach((f, i) => {
      const frame = fitFrame(f, oldW, oldH), prev = fitted[fitted.length - 1];
      if (prev && !stepDiff(prev, frame).rect) { markEnd(prev, frame); return; }
      fitted.push(frame);
      kept.push(i);
    });
    stepFrames = fitted.slice(-MAX_STEPS);
    stepFrames.trim = trimInFile(trim, kept.concat(steps.length).slice(-MAX_STEPS - 1));
    for (const layer of layers) layer.data = fitDataFrom(layer.data, oldW, oldH);
    undoStack.length = redoStack.length = 0;
    selection = null;
    floating = null;
    updateUndoButtons();
    resizeCanvas();
    changedAll();
    renderLayers();
  }
  function fitDataFrom(data, width, height) { return fitData(data, width, height); }

  /* ---- kept in this browser ---- */
  let autosaveTimer = null;
  function queueAutosave() {
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(autosave, 700);
  }
  let browserCopyFailed = false;
  function autosave() {
    try {
      localStorage.setItem(STORAGE_KEY, drawingToText());
      localStorage.setItem(STORAGE_KEY + 'File', JSON.stringify({ fileName, fileOnBoard, savedText, dirty: isDirty() }));
      if (browserCopyFailed) { browserCopyFailed = false; $('pxStatus').classList.remove('px-warning'); status('This browser keeps the drawing again.'); }
    } catch (e) {
      // full or private window: the drawing is only in the page (said once, not on every stroke)
      if (!browserCopyFailed) {
        browserCopyFailed = true;
        status('Careful: this browser cannot keep the drawing (its storage is full or blocked). Reloading the page loses it: Save it on the board or Download it.');
        $('pxStatus').classList.add('px-warning');
      }
    }
    showFileName();
  }

  function restoreFromBrowser() {
    try {
      const doc = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (doc) { W = clamp(Number(doc.width) || 64, 1, 256); H = clamp(Number(doc.height) || 64, 1, 1024); }
      if (!drawingFromObject(doc)) return false;
      const file = JSON.parse(localStorage.getItem(STORAGE_KEY + 'File')) || {};
      fileName = file.fileName || null;
      fileOnBoard = !!file.fileOnBoard && !!fileName;
      savedText = typeof file.savedText === 'string' ? file.savedText : '';
      if (file.dirty === false) savedText = contentText();   // from / to count the steps this browser had room for
      return true;
    } catch (e) { return false; }
  }

  /* ---------------- file name, saving on the board ---------------- */
  function contentText() { return drawingToText('-', false); }   // without the name: for "changed since saved"
  function isDirty() { return contentText() !== savedText; }

  // the board plays the steps of the drawing that was saved / opened last (Start playback on startup):
  // a new drawing or a file is no drawing of the board
  function forgetBoardDrawing() {
    post('/drawing/current', { index: -1 }).catch(() => { /* no connection: the note on top says so */ });
  }

  function setFile(name, onBoard) {
    fileName = name;
    fileOnBoard = !!name && onBoard;
    if (!fileOnBoard) forgetBoardDrawing();
    savedText = contentText();
    autosave();
  }

  function showFileName() {
    const label = $('pxFileName');
    if (!label) return;
    const dirty = isDirty() && (fileName || layers.some(l => l.data.some(v => v)));
    label.textContent = (fileName || tr('untitled')) + (dirty ? ' *' : '');
    label.classList.toggle('file-dirty', !!dirty);
    label.title = dirty ? tr('Changes not saved on the board (the drawing is kept in this browser)') : '';
    const del = $('pxDelete');
    del.disabled = !fileOnBoard;
    del.title = fileOnBoard ? tr('Delete "{0}" from the board', fileName) : tr('Open a drawing saved on the board to delete it');
  }

  async function fetchDrawings() {
    try { boardDrawings = await get('/drawings'); } catch (e) { boardDrawings = []; }
    if (!Array.isArray(boardDrawings)) boardDrawings = [];
    renderOpenMenu();
  }

  function renderOpenMenu() {
    const menu = $('pxOpen');
    menu.innerHTML = '';
    menu.add(new Option(tr('Open...'), ''));
    if (!boardDrawings.length) { menu.add(new Option(tr('(no drawings on the board yet)'), '')); menu.options[1].disabled = true; return; }
    const group = document.createElement('optgroup');
    group.label = tr('Saved on the board');
    for (const d of boardDrawings) group.appendChild(new Option(d.name, String(d.index)));
    menu.appendChild(group);
  }

  function confirmDiscard() {
    if (!isDirty() || !layers.some(l => l.data.some(v => v))) return true;
    return confirm(tr('"{0}" has changes that are not saved on the board. Replace it anyway? (Undo brings it back.)', fileName || tr('untitled')));
  }

  async function openFromBoard(index) {
    if (!confirmDiscard()) return;
    let doc;
    try { doc = await get('/drawing?index=' + index); } catch (e) { return; }
    if (doc && doc.ok === false) { alert(tr(doc.error)); fetchDrawings(); return; }
    const stepsBefore = stepFrames;
    pushUndo('Open from board');
    if (!drawingFromObject(doc)) { undoStack.pop(); alert(tr('This file is no drawing of the pixel editor.')); return; }
    markDrawingStart(stepsBefore);
    setFile(doc.name || tr('Untitled'), true);
    status(tr('Opened "{0}" from the board.', doc.name || tr('Untitled')));
  }

  // the same limit as MAX_DRAWING_BYTES in settings.h (one drawing saved on the board)
  const MAX_DRAWING_BYTES = 160000;

  // saving went wrong: say so where it is seen, and offer the file instead
  function saveFailed(reason) {
    reason = tr(reason);
    status(tr('Not saved: {0}', reason));
    $('pxStatus').classList.add('px-warning');
    showSaveNote('NOT saved', true);
    if (confirm(tr('The drawing was NOT saved on the board:\n{0}\n\nDownload it as a file (.json) instead, so nothing is lost?', reason))) download('project');
    return false;
  }

  async function saveToBoard(name) {
    commitFloating();
    const text = drawingToText(name);
    if (text.length > MAX_DRAWING_BYTES) {
      return saveFailed(tr('it is too big for the board ({0} KB, at most {1} KB). Fewer layers or fewer colors make it smaller.',
        Math.ceil(text.length / 1024), Math.floor(MAX_DRAWING_BYTES / 1024)));
    }
    let reply;
    try { reply = await request('/drawing/save', { method: 'POST', body: text }); }
    catch (e) {
      return saveFailed(e.name === 'AbortError' ? tr('the board did not answer in time.')
        : /^HTTP /.test(e.message) ? tr('the board answered with an error ({0}).', e.message.slice(5)) : tr('no connection to the board.'));
    }
    if (!reply || !reply.ok) return saveFailed((reply && reply.error) || 'the board did not say why.');
    $('pxStatus').classList.remove('px-warning');
    status(tr('Saved "{0}" on the board.', name));
    await fetchDrawings();
    setFile(name, true);
    showSaveNote('saved on the board');
    return true;
  }

  async function save() {
    if (!fileName) return saveAs();
    if (!fileOnBoard && boardDrawings.some(d => d.name === fileName)
        && !confirm(tr('A drawing "{0}" is already on the board. Replace it?', fileName))) return false;
    return saveToBoard(fileName);
  }

  // a name for an untitled drawing: adjective, noun and the day (30 November: 3011),
  // e.g. "Sunny Comet 3011"; one not on the board yet, where possible
  const NAME_ADJECTIVES = ['Sunny', 'Brave', 'Quiet', 'Lucky', 'Fuzzy', 'Shiny', 'Happy', 'Sleepy', 'Wild', 'Tiny',
    'Giant', 'Funky', 'Cosmic', 'Electric', 'Golden', 'Silver', 'Neon', 'Velvet', 'Crispy', 'Bouncy',
    'Dizzy', 'Gentle', 'Jolly', 'Mellow', 'Rapid', 'Secret', 'Swift', 'Witty', 'Glowing', 'Frosty',
    'Spicy', 'Sparkly', 'Wobbly', 'Curious', 'Hidden', 'Magic', 'Rusty', 'Stormy', 'Sweet', 'Zesty'];
  const NAME_NOUNS = ['Comet', 'Pixel', 'Otter', 'Rocket', 'Cactus', 'Lantern', 'Dragon', 'Meadow', 'Robot', 'Panda',
    'Island', 'Wave', 'Falcon', 'Mango', 'Planet', 'Garden', 'Rainbow', 'Tiger', 'Cloud', 'Mushroom',
    'Volcano', 'Penguin', 'Galaxy', 'Lemon', 'Forest', 'Koala', 'Crystal', 'Ember', 'Fox', 'Harbor',
    'Moon', 'Orbit', 'Pebble', 'Quokka', 'River', 'Sprout', 'Thunder', 'Walrus', 'Yeti', 'Zebra'];
  function suggestName() {
    const now = new Date();
    const day = String(now.getDate()).padStart(2, '0') + String(now.getMonth() + 1).padStart(2, '0');
    const pick = list => list[Math.floor(Math.random() * list.length)];
    let name = '';
    for (let tries = 0; tries < 20; tries++) {
      name = pick(NAME_ADJECTIVES) + ' ' + pick(NAME_NOUNS) + ' ' + day;
      if (!boardDrawings.some(d => d.name === name)) break;
    }
    return name;
  }

  async function saveAs() {
    const name = (prompt(tr('Save on the board as:'), fileName || suggestName()) || '').trim().slice(0, 40);
    if (!name) return false;
    if (!(fileOnBoard && name === fileName) && boardDrawings.some(d => d.name === name)
        && !confirm(tr('A drawing "{0}" is already on the board. Replace it?', name))) return false;
    return saveToBoard(name);
  }

  async function deleteFromBoard() {
    const drawing = fileOnBoard && boardDrawings.find(d => d.name === fileName);
    if (!drawing || !confirm(tr('Delete "{0}" from the board? The drawing stays in the editor.', drawing.name))) return;
    try { await post('/drawing/delete', { index: drawing.index }); } catch (e) { return; }
    fileOnBoard = false;
    savedText = '';
    autosave();
    await fetchDrawings();
  }

  let saveNoteTimer = null;
  function showSaveNote(text, warning) {
    const n = $('pxSaveNote');
    n.textContent = tr(text);
    n.hidden = false;
    n.classList.toggle('px-warning', !!warning);
    clearTimeout(saveNoteTimer);
    saveNoteTimer = setTimeout(() => { n.hidden = true; }, warning ? 10000 : 4000);
  }

  function status(text) { $('pxStatus').textContent = tr(text); }

  /* ---- download, open file ---- */
  // clearBlack: black pixels (LEDs off) transparent; alpha 0 - 255: opacity of every other pixel
  function pngOf(factor, clearBlack, alpha) {
    composite();
    const c = document.createElement('canvas');
    c.width = W * factor; c.height = H * factor;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    const one = document.createElement('canvas');
    one.width = W; one.height = H;
    const image = one.getContext('2d').createImageData(W, H);
    for (let i = 0; i < W * H; i++) {
      const black = !(rgb[i * 3] || rgb[i * 3 + 1] || rgb[i * 3 + 2]);
      image.data.set([rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], black && clearBlack ? 0 : alpha], i * 4);
    }
    one.getContext('2d').putImageData(image, 0, 0);
    g.drawImage(one, 0, 0, c.width, c.height);
    return c;
  }

  // SVG: one rectangle per run of equal pixels in a row, 1 unit = 1 LED, 10 px per LED
  const xmlText = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  function svgRuns(pixelAt) {   // pixelAt(i) -> [r, g, b, a 0 - 255] or null (empty)
    const out = [];
    for (let y = 0; y < H; y++) {
      let x = 0;
      while (x < W) {
        const p = pixelAt(y * W + x);
        let end = x + 1;
        while (end < W) {
          const q = pixelAt(y * W + end);
          if (!p !== !q || (p && (p[0] !== q[0] || p[1] !== q[1] || p[2] !== q[2] || p[3] !== q[3]))) break;
          end++;
        }
        if (p) out.push('<rect x="' + x + '" y="' + y + '" width="' + (end - x) + '" height="1" fill="' + toHex(p)
          + (p[3] < 255 ? '" fill-opacity="' + (p[3] / 255).toFixed(3) : '') + '"/>');
        x = end;
      }
    }
    return out.join('\n');
  }

  function svgOf(withLayers) {
    const head = '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"'
      + ' width="' + W * 10 + '" height="' + H * 10 + '" viewBox="0 0 ' + W + ' ' + H + '" shape-rendering="crispEdges">\n';
    // black pixels (LEDs off) are left out: see-through
    if (!withLayers) {
      composite();
      return head + svgRuns(i => (rgb[i * 3] || rgb[i * 3 + 1] || rgb[i * 3 + 2] ? [rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], 255] : null)) + '\n</svg>\n';
    }
    let body = '<g style="isolation:isolate">\n';
    for (const layer of layers) {
      const d = layer.data;
      const style = [];
      if (!layer.visible) style.push('display:none');
      body += '<g inkscape:groupmode="layer" inkscape:label="' + xmlText(layer.name) + '" id="layer' + layer.id + '"'
        + (layer.opacity < 100 ? ' opacity="' + layer.opacity / 100 + '"' : '') + (style.length ? ' style="' + style.join(';') + '"' : '') + '>\n'
        + svgRuns(i => (d[i * 4 + 3] && (d[i * 4] || d[i * 4 + 1] || d[i * 4 + 2]) ? [d[i * 4], d[i * 4 + 1], d[i * 4 + 2], d[i * 4 + 3]] : null)) + '\n</g>\n';
    }
    return head + body + '</g>\n</svg>\n';
  }

  function download(kind) {
    const stem = (fileName || 'drawing').replace(/[\\/:*?"<>|]+/g, '_');
    if (kind === 'project') { downloadText(stem + '.json', drawingToText(), 'application/json'); return; }
    if (kind === 'svg' || kind === 'svgLayers') {
      commitFloating();
      downloadText(stem + (kind === 'svgLayers' ? '_layers' : '') + '.svg', svgOf(kind === 'svgLayers'), 'image/svg+xml');
      return;
    }
    pngKind = kind;
    $('pxPngModal').style.display = 'block';
    $('pxPngGo').focus();
  }

  let pngKind = 'png1';
  function downloadPng() {
    $('pxPngModal').style.display = 'none';
    const stem = (fileName || 'drawing').replace(/[\\/:*?"<>|]+/g, '_');
    const factor = pngKind === 'png10' ? 10 : 1;
    const alpha = Math.round(Number($('pxPngAlpha').value) * 2.55);
    pngOf(factor, $('pxPngClear').checked, alpha).toBlob(blob => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = stem + (factor > 1 ? '_x' + factor : '') + '.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }, 'image/png');
  }

  // a picture becomes a new layer: scaled to fit (nearest pixel), in the middle
  function importPicture(file) {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const f = Math.min(W / img.width, H / img.height, 1) || 1;
      const w = Math.max(1, Math.round(img.width * f)), h = Math.max(1, Math.round(img.height * f));
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      const g = c.getContext('2d');
      g.imageSmoothingEnabled = f < 1;   // smaller: average the pixels, a pixel picture of the right size stays sharp
      g.drawImage(img, Math.floor((W - w) / 2), Math.floor((H - h) / 2), w, h);
      const data = g.getImageData(0, 0, W, H).data;
      if (!addLayer()) return;
      activeLayer().name = file.name.replace(/\.[a-z]+$/i, '').slice(0, 40);
      activeLayer().data = new Uint8ClampedArray(data);
      changedAll();
      renderLayers();
      status(tr('The picture is the new layer "{0}" ({1} x {2}).', activeLayer().name, w, h));
    };
    img.onerror = () => { URL.revokeObjectURL(url); alert(tr('This picture could not be read.')); };
    img.src = url;
  }

  async function openFile(input) {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    if (/^image\//.test(file.type) || /\.(png|gif|jpe?g|webp|bmp)$/i.test(file.name)) { importPicture(file); return; }
    let doc;
    try { doc = JSON.parse(await file.text()); } catch (e) { alert(tr('This file is no drawing (.json) and no picture.')); return; }
    if (!confirmDiscard()) return;
    const stepsBefore = stepFrames;
    pushUndo('Open file');
    if (!drawingFromObject(doc)) { undoStack.pop(); alert(tr('This file is no drawing of the pixel editor.')); return; }
    markDrawingStart(stepsBefore);
    setFile(file.name.replace(/\.json$/i, ''), false);
    savedText = '';   // not on the board yet
    showFileName();
  }

  /* ---------------- the panels ---------------- */
  let appShown = 'pixels';
  let sending = false, sendTimer = null, lastSentAt = 0;
  let panelShowsDrawing = null;   // what the board said last

  function queuePanelSend() {
    if (appShown !== 'pixels' || sendTimer) return;
    const gap = streamOpen ? STREAM_MS : 60;
    sendTimer = setTimeout(sendToPanel, Math.max(0, gap - (Date.now() - lastSentAt)));
  }

  // all of the picture to the panels again, nothing was drawn
  function markAllForPanels() {
    dirtyRect = { x0: 0, y0: 0, x1: W - 1, y1: H - 1 };
    compositeStale = true;
    queuePanelSend();
  }

  /* ---- the live stream (pixel_stream.cpp) ----
     While Pixels is shown (and the tab is visible) one WebSocket stays open to
     the board; every change goes out as one binary frame, at most every
     STREAM_MS, at most STREAM_MAX_OPEN frames waiting for their answer (else
     the changes add up and go together). sentRgb is what the panels have, so a
     frame carries only the pixels that differ. Without the stream (older
     firmware, port 81 blocked, connection lost) POST /image goes on as before;
     the stream is tried again later. */
  const STREAM_MS = 33;
  const STREAM_MAX_OPEN = 2;
  const STREAM_GIVE_UP_MS = 3000;   // no answer this long: back to POST
  let streamInfo = null;            // { port, token } from /state; null: no stream on this board; token '': not started yet
  let stream = null, streamOpen = false, streamUnanswered = 0, streamWaitingSince = 0;
  let streamRetryTimer = null, streamRetryMs = 2000, streamStarting = false;
  let sentRgb = null;               // the picture on the panels as streamed; null: unknown, send all

  function wantStream() { return appShown === 'pixels' && !document.hidden && !!streamInfo; }

  function openStream() {
    if (stream || streamRetryTimer || !wantStream()) return;
    if (!streamInfo.token) { startStream(); return; }
    const host = location.hostname.includes(':') ? '[' + location.hostname + ']' : location.hostname;
    let ws;
    try {
      ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + host + ':' + streamInfo.port
                         + '/stream?t=' + encodeURIComponent(streamInfo.token));
    } catch (e) { retryStreamLater(); return; }
    ws.binaryType = 'arraybuffer';
    stream = ws;
    ws.onopen = () => {
      if (stream !== ws) return;
      streamOpen = true;
      streamUnanswered = 0;
      sentRgb = null;
      markAllForPanels();   // the first frame is the whole picture
    };
    ws.onmessage = e => {
      if (stream !== ws || typeof e.data !== 'string') return;
      streamUnanswered = Math.max(0, streamUnanswered - 1);
      streamWaitingSince = Date.now();
      streamRetryMs = 2000;   // it works: a lost connection is tried again soon
      let reply;
      try { reply = JSON.parse(e.data); } catch (err) { return; }
      if (reply.ok === false) { sentRgb = null; status(tr('The panels did not take the picture: {0}', tr(reply.error))); }
      else showPanelState({ shown: reply.shown });
      if (dirtyRect) queuePanelSend();
    };
    ws.onclose = () => { if (stream === ws) streamLost(); };   // also after onerror
  }

  // the board starts its stream only when Pixels is opened (it takes memory); until then POST /image
  async function startStream() {
    if (streamStarting) return;
    streamStarting = true;
    let live = null;
    try { live = (await post('/image/stream')).stream; } catch (e) { /* tried again later */ }
    streamStarting = false;
    if (live && live.token) {
      streamInfo = { port: live.port, token: String(live.token) };
      openStream();
    } else retryStreamLater();
  }

  function retryStreamLater() {
    if (streamRetryTimer || !wantStream()) return;
    streamRetryTimer = setTimeout(() => { streamRetryTimer = null; openStream(); }, streamRetryMs);
    streamRetryMs = Math.min(streamRetryMs * 2, 30000);
  }

  function streamLost() {
    const wasOpen = streamOpen;
    stream = null;
    streamOpen = false;
    streamUnanswered = 0;
    sentRgb = null;
    if (wasOpen) markAllForPanels();   // a frame may be lost: all of it again, over POST for now
    retryStreamLater();
  }

  // until every frame sent has its answer (at most ms)
  async function drainStream(ms) {
    const until = Date.now() + ms;
    while (stream && streamOpen && (streamUnanswered || stream.bufferedAmount) && Date.now() < until) {
      await new Promise(done => setTimeout(done, 20));
    }
  }

  function closeStream() {
    clearTimeout(streamRetryTimer);
    streamRetryTimer = null;
    const ws = stream;
    stream = null;
    streamOpen = false;
    streamUnanswered = 0;
    sentRgb = null;
    if (ws) { try { ws.close(); } catch (e) { /* closed already */ } }
  }

  /* What changed inside r since sent, as one frame (numbers 2 bytes, low byte first):
       'R' x y w h + the RGB rows                 a rectangle
       'S' then per run: y x n + n RGB pixels     only the pixels that changed
     whichever is smaller; null when nothing changed. sent null: the rectangle.
     Two runs closer than 3 pixels become one (a run's head costs 2 pixels). */
  function encodeFrame(now, sent, width, r) {
    const w = r.x1 - r.x0 + 1, h = r.y1 - r.y0 + 1;
    const rectBytes = 9 + w * h * 3;
    if (sent && sent.length === now.length) {
      const runs = [];   // y, x, n, y, x, n ...
      let bytes = 1;
      const addRun = (y, a, b) => { runs.push(y, a, b - a + 1); bytes += 6 + (b - a + 1) * 3; };
      for (let y = r.y0; y <= r.y1 && bytes < rectBytes; y++) {
        let start = -1, last = -1;
        for (let x = r.x0; x <= r.x1; x++) {
          const i = (y * width + x) * 3;
          if (now[i] === sent[i] && now[i + 1] === sent[i + 1] && now[i + 2] === sent[i + 2]) continue;
          if (start >= 0 && x - last > 3) { addRun(y, start, last); start = x; }
          else if (start < 0) start = x;
          last = x;
        }
        if (start >= 0) addRun(y, start, last);
      }
      if (!runs.length) return null;
      if (bytes < rectBytes) {
        const out = new Uint8Array(bytes);
        out[0] = 83;   // 'S'
        let at = 1;
        for (let k = 0; k < runs.length; k += 3) {
          const y = runs[k], x = runs[k + 1], n = runs[k + 2];
          out[at] = y & 255; out[at + 1] = y >> 8; out[at + 2] = x & 255; out[at + 3] = x >> 8;
          out[at + 4] = n & 255; out[at + 5] = n >> 8;
          const from = (y * width + x) * 3;
          out.set(now.subarray(from, from + n * 3), at + 6);
          at += 6 + n * 3;
        }
        return out;
      }
    }
    const out = new Uint8Array(rectBytes);
    out[0] = 82;   // 'R'
    [r.x0, r.y0, w, h].forEach((v, k) => { out[1 + 2 * k] = v & 255; out[2 + 2 * k] = v >> 8; });
    for (let y = 0; y < h; y++) {
      const from = ((r.y0 + y) * width + r.x0) * 3;
      out.set(now.subarray(from, from + w * 3), 9 + y * w * 3);
    }
    return out;
  }

  function sendFrame() {
    if (streamUnanswered >= STREAM_MAX_OPEN || stream.bufferedAmount > 16384) {
      if (Date.now() - streamWaitingSince > STREAM_GIVE_UP_MS) {   // the board does not answer
        const ws = stream;
        streamLost();
        try { ws.close(); } catch (e) { /* closed already */ }
        return;
      }
      sendTimer = setTimeout(sendToPanel, 15);
      return;
    }
    composite();
    let r = dirtyRect;
    dirtyRect = null;
    if (!sentRgb || sentRgb.length !== rgb.length) { r = { x0: 0, y0: 0, x1: W - 1, y1: H - 1 }; sentRgb = null; }
    const frame = encodeFrame(rgb, sentRgb, W, r);
    lastSentAt = Date.now();
    if (!frame) return;   // nothing changed on the panels
    if (!streamUnanswered) streamWaitingSince = Date.now();
    stream.send(frame);
    streamUnanswered++;
    if (!sentRgb) { sentRgb = new Uint8ClampedArray(rgb); return; }
    const w = r.x1 - r.x0 + 1;
    for (let y = r.y0; y <= r.y1; y++) {
      const from = (y * W + r.x0) * 3;
      sentRgb.set(rgb.subarray(from, from + w * 3), from);
    }
  }

  function base64Rect(r) {
    composite();
    const w = r.x1 - r.x0 + 1, h = r.y1 - r.y0 + 1;
    let text = '';
    for (let y = r.y0; y <= r.y1; y++) {
      const from = (y * W + r.x0) * 3;
      text += String.fromCharCode.apply(null, rgb.subarray(from, from + w * 3));
    }
    return { w, h, data: btoa(text) };
  }

  async function sendToPanel() {
    sendTimer = null;
    if (appShown !== 'pixels' || !dirtyRect) return;
    if (sending || !boardSize) { sendTimer = setTimeout(sendToPanel, 80); return; }
    if (streamOpen) { sendFrame(); return; }
    const r = dirtyRect;
    dirtyRect = null;
    const { w, h, data } = base64Rect(r);
    sending = true;
    try {
      const reply = await request('/image?x=' + r.x0 + '&y=' + r.y0 + '&w=' + w + '&h=' + h + '&show=1', { method: 'POST', body: data });
      if (reply.ok === false) status(tr('The panels did not take the picture: {0}', tr(reply.error)));
      if (reply.image) showPanelState(reply.image);
    } catch (e) {
      sendAgain(0, 0, W - 1, H - 1);   // all of it again once the board answers
      lastSentAt = Date.now() + 2000;
    } finally {
      sending = false;
      lastSentAt = Math.max(lastSentAt, Date.now());
      if (dirtyRect) queuePanelSend();
    }
  }

  function showPanelState(image) {
    panelShowsDrawing = !!image.shown;
    const noteBox = $('pxPanelNote');
    if (appShown !== 'pixels' || panelShowsDrawing) { noteBox.hidden = true; return; }
    $('pxPanelText').textContent = tr('The panels show something else now (the waiting screen, or the panels are off by the schedule).');
    noteBox.hidden = false;
  }

  let boardSize = null;   // { width, height } of the panels, from /state

  // called by applyState() in app.js with every /state
  function applyState(state) {
    if (state.image && state.image.height > 0) {
      const first = !boardSize;
      boardSize = { width: state.image.width, height: state.image.height };
      if (boardSize.width !== W || boardSize.height !== H) {
        if (layers.some(l => l.data.some(v => v)) && !first) status(tr('The panels are {0} x {1} now: the drawing was cut or extended at the bottom (Undo cannot bring the cut rows back).', boardSize.width, boardSize.height));
        setSize(boardSize.width, boardSize.height);
      }
      if (first && appShown === 'pixels') { changedAll(); }
      if (!sending && !dirtyRect && !streamUnanswered) showPanelState(state.image);
      const live = state.image.stream;   // missing on older firmware: POST only
      streamInfo = live && live.port ? { port: live.port, token: String(live.token || '') } : null;
      openStream();
    } else if (state.image && state.image.height === 0) {
      status('The panels did not start (see Panels): nothing can be shown.');
    }
    const sleep = state.schedule && state.schedule.isOff;
    $('pxSleepNote').hidden = !sleep;
  }

  // the page is the pixel editor only: this starts it
  async function showApp() {
    appShown = 'pixels';
    document.body.dataset.app = 'pixels';
    $('pixelsApp').hidden = false;
    resizeCanvas();
    changedAll();   // the whole picture to the panels
    openStream();
    if (!boardDrawings.length) fetchDrawings();
    if (typeof updateControlVisibility === 'function') updateControlVisibility();   // Motion: the pen rows in Pixels
    if (typeof layoutModules === 'function') layoutModules(false);
  }

  /* ---------------- the motion pen ----------------
     With Motion on (UP on the board switches it, motion.ino) tilting the
     board moves a pen over the drawing; while DOWN is held it draws with the
     tool like the mouse (Motion module: "DOWN button draws"). The page asks
     /motion often while the pen is on, seldom while it is off (to see UP). */
  const PEN_ID = 'motion-pen';
  let pen = null;          // { x, y } on the picture, or null (Motion off)
  let penPressed = false;
  let penPolling = false;

  function penEvent(p) {
    return { pen: { x: p.x, y: p.y, fx: p.x, fy: p.y }, pointerId: PEN_ID, button: 0, buttons: 1, shiftKey: false, altKey: false, preventDefault() {} };
  }

  function applyMotion(m) {
    const on = !!(m && m.enabled && m.found && m.penX !== undefined);
    const p = on ? { x: clamp(Math.round(m.penX), 0, W - 1), y: clamp(Math.round(m.penY), 0, H - 1) } : null;
    const moved = !pen !== !p || (p && (p.x !== pen.x || p.y !== pen.y));
    pen = p;
    const down = !!(p && opts.penDraws && m.buttonDown);
    if (down && !penPressed) {
      penPressed = true;
      if (playback) stopPlayback();
      pointerDown(penEvent(p));
    } else if (down && moved) pointerMove(penEvent(p));
    else if (!down && penPressed) {
      penPressed = false;
      pointerUp(penEvent(pen || stroke && stroke.last || { x: 0, y: 0 }));
    }
    if (moved) {
      if (p && !stroke) { hover = { x: p.x, y: p.y }; $('pxCoords').textContent = tr('pen') + ' ' + p.x + ', ' + p.y; }
      queueRender();
    }
    const note = $('pxPenNote');
    if (note) note.textContent = !m ? '' : !m.enabled ? tr('Pen off (UP on the board switches it on).')
      : !m.found ? tr('No motion sensor found on this board.') : p ? tr('Pen at {0}, {1}', p.x, p.y) + (opts.penDraws ? tr(m.buttonDown ? ', drawing' : ' (hold DOWN to draw)') : '') : tr('Pen starting...');
  }

  async function pollPen() {
    if (penPolling || appShown !== 'pixels' || document.hidden) return;
    penPolling = true;
    try { applyMotion(await get('/motion')); } catch (e) { /* the note on top says so */ }
    finally { penPolling = false; }
  }

  function initPen() {
    let last = 0;
    const tick = () => {
      const now = Date.now();
      if (now - last >= (pen ? 60 : 400)) { last = now; pollPen(); }
      setTimeout(tick, 30);
    };
    tick();
    const box = $('motionPenDraws');
    if (box) {
      box.checked = opts.penDraws !== false;
      box.addEventListener('change', () => { opts.penDraws = box.checked; saveOptions(); });
    }
  }

  /* ---------------- Playback: the steps of the drawing again ----------------
     The frames are the steps kept with the drawing (stepFrames: saved in its
     file, or too old for undo), the undo snapshots since the drawing was made
     or opened (markDrawingStart) and the drawing as it is now, put together
     once when Play starts; steps that changed nothing on the picture are left out.
     The steps are saved with the drawing (board, file, this browser, see
     stepsToFile), so a drawing opened later or after a reload plays its steps.
     While it plays composite() shows a frame instead of the layers, so the
     screen and the panels follow; the drawing itself is not touched.
     Afterglow: a step that was left stays visible and fades out over that
     many 100 ms (each LED shows the brightest of the frames still glowing). */
  let playback = null;   // { frames, pos, dir, playing, glow: [{ rgb, left }], timer, lastStep, lastSent }

  // stepsBefore: the steps of the drawing before (Undo brings them back with it)
  function markDrawingStart(stepsBefore = stepFrames) {
    if (!undoStack.length) return;
    const snap = undoStack[undoStack.length - 1];
    snap.drawingStart = true;
    snap.stepsBefore = stepsBefore;
    snap.act = { k: 'New / Open', l: '' };
  }

  // the pictures of the steps, the ones during each stroke too (the info of a frame: frameInfo)
  function playbackFrames() {
    let from = 0;
    for (let i = undoStack.length - 1; i >= 0; i--) if (undoStack[i].drawingStart) { from = i + 1; break; }
    const all = stepFrames.slice();
    for (let i = from; i < undoStack.length; i++) {
      const before = i > from ? infoAfter(undoStack[i - 1]) : i === 0 ? undoStack[0].prevInfo : null;
      for (const f of stepFramesOf(undoStack[i], before)) all.push(f);
    }
    const now = compositeLayers(layers, new Uint8ClampedArray(W * H * 3));
    const lastStep = undoStack[undoStack.length - 1];
    frameInfo.set(now, lastStep && undoStack.length > from ? infoAfter(lastStep) : { end: true });
    all.push(now);
    const frames = [];
    for (const frame of all) {
      const prev = frames[frames.length - 1];
      if (prev && !stepDiff(prev, frame).rect) { markEnd(prev, frame); continue; }   // only the selection or a name changed
      frames.push(frame);
    }
    return frames;
  }

  /* ---- the steps kept with the drawing ----
     stepFrames: pictures (RGB, W x H, as on the panels) of the steps before
     the undo stack. In the file:
       "steps": { "width", "height", "base": the first picture,
                  "diffs": [[x, y, w, h, the rectangle of the next picture], ...] }
     pictures as runs [count - 1, r, g, b] (4 bytes, up to 256 equal pixels), base64. */
  const MAX_STEPS = 1500;   // pictures, the ones during strokes too
  const MAX_STEPS_BYTES = 80000;
  let stepFrames = [];
  const diffCache = new WeakMap();   // picture -> { prev, rect, text }: what changed since the picture before
  const fullCache = new WeakMap();   // picture -> the whole picture packed

  function snapFrame(snap) {
    if (!snap.frame) snap.frame = compositeLayers(snap.layers, new Uint8ClampedArray(W * H * 3));
    return snap.frame;
  }

  /* what Playback shows with a picture (frameInfo: picture -> info):
       act: the step it belongs to (see actionRecord), dt: ms the picture waits before it is
       shown at real time, pen: [x, y] where the pointer was, end: the picture the step ended with.
     A picture without info (drawings saved before the steps had it): end, no act. */
  const frameInfo = new WeakMap();
  const SUB_MS = 50;          // at most one picture during a stroke per this many ms ...
  const MAX_SUBS = 120;       // ... and per stroke this many (more: every second one goes, the gap doubles)
  const STEP_PAUSE = 250;     // ms before the first picture of the next step
  const END_PAUSE = 400;      // ms a step without pictures during it is shown
  // Playback "as drawn", so every step can be seen (at Speed 4; same numbers in pixel_playback.ino):
  const MIN_STROKE = 800;     // a stroke drawn faster than this is stretched to it
  const MIN_HOLD = 600;       // a finished step stays at least this long

  // what the picture after the step snap has
  function infoAfter(snap) {
    const last = snap.subs && snap.subs.length ? snap.subs[snap.subs.length - 1] : null;
    return { act: snap.act || null, dt: last ? 40 : END_PAUSE, pen: last ? last.pen : null, end: true };
  }

  // a picture that equals the one before it is left out: it was the end of that step
  function markEnd(prev, frame) {
    const info = frameInfo.get(frame);
    if (!info || !info.end) return;
    const was = frameInfo.get(prev);
    frameInfo.set(prev, was ? Object.assign({}, was, { end: true }) : { end: true });
  }

  function cropRGB(frame, r) {
    const out = new Uint8ClampedArray(r.w * r.h * 3);
    for (let y = 0; y < r.h; y++) {
      const from = ((r.y + y) * W + r.x) * 3;
      out.set(frame.subarray(from, from + r.w * 3), y * r.w * 3);
    }
    return out;
  }

  function pasteRGB(frame, r, data) {
    for (let y = 0; y < r.h; y++) frame.set(data.subarray(y * r.w * 3, (y + 1) * r.w * 3), ((r.y + y) * W + r.x) * 3);
  }

  // the pictures during the step snap (new copies, each with its info)
  function subFrames(snap) {
    const out = [];
    let f = snapFrame(snap);
    snap.subs.forEach((sub, i) => {
      f = f.slice();
      pasteRGB(f, sub.r, sub.d);
      frameInfo.set(f, { act: snap.act || null, dt: i ? Math.max(0, sub.t - snap.subs[i - 1].t) : Math.max(sub.t, STEP_PAUSE), pen: sub.pen, end: false });
      out.push(f);
    });
    return out;
  }

  // the picture before the step snap (info: what the step before it left), then the pictures during it
  function stepFramesOf(snap, before) {
    const base = snapFrame(snap);
    frameInfo.set(base, before ? Object.assign({}, before, { end: true }) : { end: true });
    return [base].concat(snap.subs ? subFrames(snap) : []);
  }

  // a picture of the stroke going on (stroke.snap): at most every SUB_MS ms; force: the last one
  function captureSub(pen, force) {
    const s = stroke;
    if (!s || !s.snap || !s.snap.subs || playback) return;
    const now = performance.now();
    if (!force && now - (s.subAt || 0) < (s.subMs || SUB_MS)) return;
    const pic = compositeLayers(layers, new Uint8ClampedArray(W * H * 3));
    const c = stepDiff(s.pic || snapFrame(s.snap), pic);
    if (!c.rect) return;
    s.subAt = now;
    s.pic = pic;
    const subs = s.snap.subs;
    subs.push({ r: c.rect, d: cropRGB(pic, c.rect), t: Math.round(now - s.t0), pen: pen ? [pen.x, pen.y] : null });
    if (subs.length > MAX_SUBS) { thinSubs(s.snap); s.subMs = (s.subMs || SUB_MS) * 2; }
  }

  // every second picture during the step goes (the last stays)
  function thinSubs(snap) {
    const frames = subFrames(snap), keep = [];
    for (let i = 1; i < frames.length; i += 2) keep.push(i);
    if (keep[keep.length - 1] !== frames.length - 1) keep.push(frames.length - 1);
    let prev = snapFrame(snap);
    const out = [];
    for (const i of keep) {
      const c = stepDiff(prev, frames[i]);
      if (c.rect) out.push({ r: c.rect, d: cropRGB(frames[i], c.rect), t: snap.subs[i].t, pen: snap.subs[i].pen });
      prev = frames[i];
    }
    snap.subs = out;
  }

  // frames: pictures to keep after the older ones (a step too old for undo)
  function keepSteps(frames) {
    const list = stepFrames.slice();
    for (const frame of frames) {
      const prev = list[list.length - 1];
      if (prev && !stepDiff(prev, frame).rect) { markEnd(prev, frame); continue; }
      list.push(frame);
    }
    const gone = Math.max(0, list.length - MAX_STEPS), trim = trimOf();
    stepFrames = list.slice(gone);
    // the oldest pictures went: from / to count from the new first one
    stepFrames.trim = trim.to && trim.to <= gone ? { from: 0, to: 0 }
      : { from: Math.max(0, trim.from - gone), to: trim.to && trim.to - gone };
  }

  /* ---- the part that plays ----
     stepFrames.trim = { from, to }: picture numbers in playbackFrames(), to 0 = up to the last
     one. It hangs on the list, so Undo of New / Open brings it back with the steps. Nothing is
     cut away. The board reads the same two values from the file (pixel_playback.ino). */
  function trimOf() { return stepFrames.trim || { from: 0, to: 0 }; }

  // the first and last picture that play, of pictures 0 ... last (same rule on the board)
  function trimBounds(last) {
    const t = trimOf(), lo = t.from < last ? t.from : 0;
    return { lo, hi: t.to > lo && t.to < last ? t.to : last };
  }

  // kept: which pictures of the page are in the file, in order. from moves on to the next one
  // that is there, to back to the one before; nothing left between them: the whole recording
  function trimInFile(trim, kept) {
    const last = kept.length - 1;
    let from = kept.findIndex(k => k >= trim.from), to = last;
    if (from < 0) from = 0;
    if (trim.to) while (to >= 0 && kept[to] > trim.to) to--;
    return to <= from ? { from: 0, to: 0 } : { from, to: to === last ? 0 : to };
  }

  // drawings saved before there was from / to: everything plays
  function setTrimFromFile(pb) {
    const num = v => (Number.isFinite(Number(v)) ? clamp(Math.round(Number(v)), 0, MAX_STEPS * 2) : 0);
    const from = num(pb && pb.from), to = num(pb && pb.to);
    const gone = stepFrames.gone || 0;
    stepFrames.trim = to && to <= Math.max(from, gone) ? { from: 0, to: 0 } : { from: Math.max(0, from - gone), to: to && to - gone };
  }

  // from / to: picture numbers, last: the number of the last picture
  function setTrim(from, to, last) {
    from = clamp(from, 0, last - 1);
    to = clamp(to, 1, last);
    if (to <= from) return;
    stepFrames.trim = { from, to: to === last ? 0 : to };
    showTrim();
    queueAutosave();
  }

  // a picture of another size keeps its info
  function fitFrame(frame, width, height) {
    const out = fitRGB(frame, width, height);
    if (out !== frame && frameInfo.has(frame)) frameInfo.set(out, frameInfo.get(frame));
    return out;
  }

  // the rectangle where frame differs from prev (null: the same picture)
  function stepDiff(prev, frame) {
    let c = diffCache.get(frame);
    if (c && c.prev === prev) return c;
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 3;
        if (prev[i] === frame[i] && prev[i + 1] === frame[i + 1] && prev[i + 2] === frame[i + 2]) continue;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        y1 = y;
      }
    }
    c = { prev, rect: x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }, text: null };
    diffCache.set(frame, c);
    return c;
  }

  function packRGB(rgb, width, x0, y0, w, h) {
    const bytes = [];
    let run = 0, r = 0, g = 0, b = 0;
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) {
        const i = (y * width + x) * 3;
        if (run && run < 256 && rgb[i] === r && rgb[i + 1] === g && rgb[i + 2] === b) { run++; continue; }
        if (run) bytes.push(run - 1, r, g, b);
        r = rgb[i]; g = rgb[i + 1]; b = rgb[i + 2]; run = 1;
      }
    }
    if (run) bytes.push(run - 1, r, g, b);
    let text = '';
    for (let k = 0; k < bytes.length; k += 0x6000) text += String.fromCharCode.apply(null, bytes.slice(k, k + 0x6000));
    return btoa(text);
  }

  // false when the runs do not fill the rectangle exactly
  function unpackRGBInto(text, rgb, width, x0, y0, w, h) {
    let raw;
    try { raw = atob(text); } catch (e) { return false; }
    let p = 0;
    const n = w * h;
    for (let k = 0; k + 3 < raw.length && p < n; k += 4) {
      const run = raw.charCodeAt(k) + 1, r = raw.charCodeAt(k + 1), g = raw.charCodeAt(k + 2), b = raw.charCodeAt(k + 3);
      for (let m = 0; m < run && p < n; m++, p++) {
        const i = ((y0 + Math.floor(p / w)) * width + x0 + p % w) * 3;
        rgb[i] = r; rgb[i + 1] = g; rgb[i + 2] = b;
      }
    }
    return p === n;
  }

  // a picture of another size: it keeps its top left corner, the rest black
  function fitRGB(rgb, width, height) {
    if (width === W && height === H) return rgb;
    const out = new Uint8ClampedArray(W * H * 3);
    for (let y = 0; y < Math.min(height, H); y++) {
      for (let x = 0; x < Math.min(width, W); x++) {
        const s = (y * width + x) * 3, d = (y * W + x) * 3;
        out[d] = rgb[s]; out[d + 1] = rgb[s + 1]; out[d + 2] = rgb[s + 2];
      }
    }
    return out;
  }

  // the newest pictures that fit into budget characters; null when none (fewer than 2 pictures).
  // Over half of the budget used: only the pictures that ended a step go on (the ones during the older strokes are left out).
  function stepsToFile(frames, budget) {
    if (frames.length < 2 || budget < 1000) return null;
    const full = frame => {
      let t = fullCache.get(frame);
      if (t === undefined) { t = packRGB(frame, W, 0, 0, W, H); fullCache.set(frame, t); }
      return t;
    };
    const diffs = [], actions = [], actIndex = new Map(), kept = [frames.length - 1];
    let used = 0, later = frames.length - 1, first = later;
    for (let k = later - 1; k >= 0; k--) {
      const info = frameInfo.get(frames[later]), before = frameInfo.get(frames[k]);
      if (used > budget / 2 && k > 0 && before && !before.end) continue;
      const c = stepDiff(frames[k], frames[later]);
      if (!c.rect) continue;
      if (c.text === null) { const r = c.rect; c.text = packRGB(frames[later], W, r.x, r.y, r.w, r.h); }
      const entry = [c.rect.x, c.rect.y, c.rect.w, c.rect.h, c.text];
      let size = c.text.length + 30;
      if (info) {
        let a = -1;
        if (info.act) {
          const key = JSON.stringify(info.act);
          a = actIndex.get(key);
          if (a === undefined) { a = actions.length; actions.push(info.act); actIndex.set(key, a); size += key.length + 2; }
        }
        entry.push(a, Math.round(clamp(info.dt || 0, 0, 65535)), info.pen ? info.pen[0] : -1, info.pen ? info.pen[1] : -1, info.end ? 1 : 0);
        size += 22;
      }
      if (used + size + full(frames[k]).length > budget) break;
      used += size;
      diffs.unshift(entry);
      kept.unshift(k);
      first = k;
      later = k;
    }
    if (!diffs.length) return null;
    return { width: W, height: H, base: full(frames[first]), actions, diffs, kept };   // kept: for from / to (trimInFile), not saved
  }

  // a step of a file: only what makes sense is kept (a broken one is left out)
  function actFromFile(a) {
    if (!a || typeof a !== 'object') return null;
    const color = c => Array.isArray(c) && c.length === 3 && c.every(v => Number.isFinite(Number(v))) ? c.map(v => clamp(Math.round(Number(v)), 0, 255)) : undefined;
    const act = { k: String(a.k || '').slice(0, 40), l: String(a.l || '').slice(0, 40) };
    for (const key of ['c', 'f', 'b']) { const c = color(a[key]); if (c) act[key] = c; }
    if (a.o && typeof a.o === 'object') {
      act.o = {};
      for (const key of Object.keys(a.o).slice(0, 24)) {
        const v = a.o[key];
        if (typeof v === 'number' || typeof v === 'boolean') act.o[key] = v;
        else if (typeof v === 'string') act.o[key] = v.slice(0, 40);
      }
    }
    return act.k ? act : null;
  }

  // the "steps" of a file: a broken step ends the list there; [] for files without steps.
  // Saved before the steps had tool, colors and timing (entries of 5 values): pictures only.
  function stepsFromFile(steps) {
    if (!steps || typeof steps !== 'object' || !Array.isArray(steps.diffs)) return [];
    const width = clamp(Math.round(Number(steps.width)) || 0, 0, 256), height = clamp(Math.round(Number(steps.height)) || 0, 0, 1024);
    if (!width || !height) return [];
    const actions = (Array.isArray(steps.actions) ? steps.actions.slice(0, 2000) : []).map(actFromFile);
    let frame = new Uint8ClampedArray(width * height * 3);
    if (!unpackRGBInto(String(steps.base || ''), frame, width, 0, 0, width, height)) return [];
    const frames = [frame];
    for (const d of steps.diffs.slice(0, 5000)) {
      if (!Array.isArray(d) || d.length < 5) break;
      const [x, y, w, h] = d.slice(0, 4).map(v => Math.round(Number(v)));
      if (!(w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= width && y + h <= height)) break;
      frame = frame.slice();
      if (!unpackRGBInto(String(d[4]), frame, width, x, y, w, h)) break;
      if (d.length >= 10) {
        const dt = Number(d[6]), px = Number(d[7]), py = Number(d[8]);
        frameInfo.set(frame, {
          act: actions[Number(d[5])] || null,
          dt: Number.isFinite(dt) ? clamp(Math.round(dt), 0, 65535) : undefined,
          pen: px >= 0 && py >= 0 ? [Math.round(px), Math.round(py)] : null,
          end: d[9] === 1 || d[9] === true,
        });
      }
      frames.push(frame);
    }
    const kept = frames.slice(-MAX_STEPS).map(f => fitFrame(f, width, height));
    kept.gone = frames.length - kept.length;   // for from / to
    return kept;
  }

  function startPlayback() {
    commitFloating();
    const frames = playbackFrames();
    if (frames.length < 2) { status('Playback: no steps to play yet (draw something; drawings saved before 2026-11-22 start without steps).'); return false; }
    playback = { frames, pos: frames.length - 1, dir: 1, playing: false, glow: [], timer: null, lastStep: 0, lastSent: 0 };
    hover = null;
    showPlayback();
    return true;
  }

  function stopPlayback() {
    if (!playback) return;
    clearTimeout(playback.timer);
    cancelAnimationFrame(playback.raf);
    playback = null;
    sendAgain(0, 0, W - 1, H - 1);   // the drawing as it is again, on the screen and the panels
    showPlayback();
  }

  function glowMs() { return opts.playGlow * 100; }

  // the frame shown now, with the afterglow of the frames left a moment ago
  function playbackPicture() {
    const p = playback;
    const now = performance.now(), glow = glowMs();
    p.glow = glow > 0 ? p.glow.filter(g => now - g.left < glow) : [];
    const frame = p.frames[p.pos];
    if (!p.glow.length) return frame;
    const out = frame.slice();
    for (const g of p.glow) {
      const k = 1 - (now - g.left) / glow;
      const f = g.rgb;
      for (let i = 0; i < out.length; i++) { const v = f[i] * k; if (v > out[i]) out[i] = v; }
    }
    return out;
  }

  function goToStep(pos) {
    const p = playback;
    pos = clamp(pos, 0, p.frames.length - 1);
    if (pos === p.pos) return;
    if (glowMs() > 0) p.glow.push({ rgb: p.frames[p.pos], left: performance.now() });
    p.pos = pos;
    showPlaybackPosition();
    refreshPlayback(true);
  }

  // the screen every animation frame, the panels at most every STREAM_MS over the stream
  // (only what changed), every 100 ms over POST (a new connection each time)
  function refreshPlayback(force) {
    const p = playback;
    if (!p) return;
    compositeStale = true;
    queueRender();
    const now = performance.now();
    if (force || now - p.lastSent >= (streamOpen ? STREAM_MS : 100)) {
      p.lastSent = now;
      dirtyRect = { x0: 0, y0: 0, x1: W - 1, y1: H - 1 };
      queuePanelSend();
    }
    cancelAnimationFrame(p.raf);
    if (p.playing || p.glow.length) p.raf = requestAnimationFrame(() => tickPlayback());
  }

  // the next step in the direction; false at the end (no loop). Back and forth
  // without loop: to the end, turn round once, back to the start, stop.
  function advance() {
    const p = playback, { lo, hi } = trimBounds(p.frames.length - 1);
    if (opts.playDirection === 'pingpong') {
      let next = p.pos + p.dir;
      if (next < lo || next > hi) {
        if (!opts.playLoop && p.turned) return false;
        p.dir = -p.dir;
        p.turned = true;
        next = p.pos + p.dir;
      }
      goToStep(next);
      return true;
    }
    const step = opts.playDirection === 'backward' ? -1 : 1;
    let next = p.pos + step;
    if (next < lo || next > hi) {
      if (!opts.playLoop) return false;
      next = step > 0 ? lo : hi;
    }
    goToStep(next);
    return true;
  }

  // ms before the next picture: as long as it took to draw (Speed 4 = as drawn, 8 = twice as fast;
  // pauses are cut short), or 1000 / Speed for pictures without timing
  function stepDelay() {
    const p = playback, fixed = 1000 / opts.playSpeed;
    // 1 s hold at the first and last picture when it loops or turns round (not reversing at once)
    const { lo, hi } = trimBounds(p.frames.length - 1);
    const hold = (opts.playLoop || opts.playDirection === 'pingpong') && (p.pos === lo || p.pos === hi) ? 1000 : 0;
    if (!opts.playRealtime) return fixed + hold;
    const dir = opts.playDirection === 'backward' ? -1 : opts.playDirection === 'pingpong' ? p.dir : 1;
    const next = dir > 0 ? p.pos + 1 : p.pos;   // the picture whose timing counts
    if (next <= lo || next > hi) return fixed + hold;
    let ms = drawnMs(p.frames[next]) + strokeStretch(p.frames, next, lo, hi);
    if (p.pos === lo || endsStep(p.frames[p.pos])) ms = Math.max(ms, MIN_HOLD);
    return ms * 4 / opts.playSpeed + hold;
  }

  // pictures without timing: a step each, 1000 / 4 ms
  function endsStep(frame) {
    const info = frameInfo.get(frame);
    return !info || info.dt === undefined || !!info.end;
  }

  function drawnMs(frame) {
    const info = frameInfo.get(frame);
    // min 40 ms: the first pictures of a stroke are close together; long pauses are cut
    return !info || info.dt === undefined ? 250 : clamp(info.dt, 40, 600);
  }

  // ms added before picture k when the stroke it belongs to is shorter than MIN_STROKE
  // (counted from its first picture to its last, spread evenly)
  // lo, hi: the part that plays; its first picture counts as a finished step, as on the board
  function strokeStretch(frames, k, lo, hi) {
    let first = k, end = k;
    while (first - 1 > lo && !endsStep(frames[first - 1])) first--;
    while (end < hi && !endsStep(frames[end])) end++;
    if (k === first || end === first) return 0;
    let sum = 0;
    for (let i = first + 1; i <= end; i++) sum += drawnMs(frames[i]);
    return Math.max(0, MIN_STROKE - sum) / (end - first);
  }

  function tickPlayback() {
    const p = playback;
    if (!p) return;
    if (document.hidden) { p.raf = requestAnimationFrame(() => tickPlayback()); return; }   // paused while the tab is hidden
    if (p.playing && performance.now() - p.lastStep >= stepDelay()) {
      p.lastStep = performance.now();
      if (!advance()) { p.playing = false; showPlayback(); }
    }
    refreshPlayback(false);
  }

  function togglePlay() {
    if (!playback && !startPlayback()) return;
    const p = playback, { lo, hi } = trimBounds(p.frames.length - 1);
    p.playing = !p.playing;
    if (p.playing) {
      // at the end where it would stop: start from the other end
      p.turned = false;
      if (opts.playDirection === 'backward') { if (p.pos <= lo || p.pos > hi) goToStep(hi); }
      else if (opts.playDirection === 'pingpong') { if (p.pos < lo || p.pos > hi) goToStep(lo); p.dir = p.pos === hi ? -1 : 1; p.turned = p.pos === hi && opts.playLoop; if (p.pos === hi && !opts.playLoop) { p.dir = 1; goToStep(lo); } }
      else if (p.pos < lo || p.pos >= hi) goToStep(lo);
      p.lastStep = performance.now();
    }
    showPlayback();
    refreshPlayback(true);
  }

  function stepBy(delta) {
    if (!playback && !startPlayback()) return;
    playback.playing = false;
    goToStep(playback.pos + delta);
    showPlayback();
  }

  // |< and >|: the ends of the part that plays
  function stepToEnd(atEnd) {
    if (!playback && !startPlayback()) return;
    const { lo, hi } = trimBounds(playback.frames.length - 1);
    stepBy((atEnd ? hi : lo) - playback.pos);
  }

  // the two handles under the Step slider, and what they leave out dimmed on both
  function showTrim() {
    const t = trimOf(), last = playback ? playback.frames.length - 1 : 0;
    $('pxTrim').hidden = !playback;
    $('pxTrimStart').disabled = !playback || playback.pos >= last;
    $('pxTrimEnd').disabled = !playback || playback.pos <= 0;
    $('pxTrimAll').disabled = !t.from && !t.to;
    $('pxTrimText').textContent = t.from || t.to ? tr('Plays step {0} to {1}', t.from + 1, t.to ? t.to + 1 : tr('the last')) : '';
    const { lo, hi } = playback ? trimBounds(last) : { lo: 0, hi: 0 };
    $('pxPlayback').style.setProperty('--trim-from', (last ? lo / last * 100 : 0) + '%');
    $('pxPlayback').style.setProperty('--trim-to', (last ? hi / last * 100 : 100) + '%');
    for (const [id, value] of [['pxTrimFrom', lo], ['pxTrimTo', hi]]) {
      const h = $(id);
      h.setAttribute('aria-valuemin', 1);
      h.setAttribute('aria-valuemax', last + 1);
      h.setAttribute('aria-valuenow', value + 1);
    }
  }

  // a handle goes to picture n, and that picture is shown
  function moveTrim(isEnd, n) {
    const last = playback.frames.length - 1, { lo, hi } = trimBounds(last);
    n = isEnd ? clamp(n, lo + 1, last) : clamp(n, 0, hi - 1);
    playback.playing = false;
    setTrim(isEnd ? lo : n, isEnd ? n : hi, last);
    goToStep(n);
    showPlayback();
  }

  function initTrimHandle(id, isEnd) {
    const handle = $(id);
    handle.addEventListener('pointerdown', e => { if (playback && e.button === 0) { handle.setPointerCapture(e.pointerId); handle.focus(); e.preventDefault(); } });
    handle.addEventListener('pointermove', e => {
      if (!playback || !handle.hasPointerCapture(e.pointerId)) return;
      const box = $('pxTrim').getBoundingClientRect();
      moveTrim(isEnd, Math.round((e.clientX - box.left) / box.width * (playback.frames.length - 1)));
    });
    handle.addEventListener('keydown', e => {
      const delta = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10 }[e.key];
      if (!delta || !playback) return;
      e.preventDefault();
      e.stopPropagation();   // else the key ends the playback
      const { lo, hi } = trimBounds(playback.frames.length - 1);
      moveTrim(isEnd, (isEnd ? hi : lo) + delta);
    });
  }

  function showPlaybackPosition() {
    const pos = $('pxPlayPos');
    showTrim();
    if (!playback) { pos.max = 0; pos.value = 0; $('pxPlayPosValue').textContent = '-'; showPlaybackInfo(); return; }
    pos.max = playback.frames.length - 1;
    pos.value = playback.pos;
    $('pxPlayPosValue').textContent = (playback.pos + 1) + ' / ' + playback.frames.length;
    showPlaybackInfo();
  }

  const OPTION_NAMES = { sprayRadius: 'radius', fillDensity: 'fill density', sampleAll: 'all layers', gradType: 'gradient', gradTo: 'to', gradSteps: 'steps', gradDither: 'dither', textValue: 'text', textFont: 'font', textScale: 'scale', textSpacing: 'spacing', textAlign: 'align', blurStrength: 'strength', distortMode: 'mode', particleRandom: 'random particles', rotateSmooth: 'smooth', fillRestBack: 'rest back' };

  // what the picture on show was made with: tool, color, settings (the step it belongs to)
  function showPlaybackInfo() {
    const box = $('pxPlayInfo');
    if (!box) return;
    const info = playback && frameInfo.get(playback.frames[playback.pos]);
    const act = info && info.act;
    const key = act ? JSON.stringify(act) : '';
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    box.textContent = '';
    if (!act) { box.textContent = playback ? tr('No tool recorded for this step.') : ''; return; }
    // drawings made with a tool that is gone keep it in their history
    const tl = TOOLS.find(t => t.id === act.k) || { fill: { name: 'Fill' } }[act.k];
    const name = document.createElement('b');
    name.textContent = tr(tl ? tl.name : act.k);
    box.appendChild(name);
    const swatch = (c, title) => {
      const sw = document.createElement('span');
      sw.className = 'px-swatch';
      sw.style.background = toHex(c);
      sw.title = tr(title) + ' ' + toHex(c);
      box.appendChild(document.createTextNode(' '));
      box.appendChild(sw);
    };
    if (act.c) swatch(act.c, 'Color');
    if (act.f && act.b && (toHex(act.f) !== toHex(act.c) || toHex(act.b) !== toHex(act.c))) {
      box.appendChild(document.createTextNode(' ' + tr('front')));
      swatch(act.f, 'Front');
      box.appendChild(document.createTextNode(' ' + tr('back')));
      swatch(act.b, 'Back');
    }
    const parts = Object.entries(act.o || {}).filter(([, v]) => v !== '' && v !== false).map(([k, v]) => v === true ? tr(OPTION_NAMES[k] || k) : tr(OPTION_NAMES[k] || k) + ' ' + (typeof v === 'string' ? tr(v) : v));
    if (act.l && tl) parts.push(tr('layer "{0}"', act.l));
    if (parts.length) box.appendChild(document.createTextNode(' \u00b7 ' + parts.join(' \u00b7 ')));
  }

  function showPlayback() {
    const playing = !!(playback && playback.playing);
    $('pxPlayToggle').innerHTML = playing ? '&#10073;&#10073; ' + tr('Pause') : '&#9654; ' + tr('Play');
    $('pxPlayStop').disabled = !playback;
    $('pxPlaySpeedValue').textContent = opts.playRealtime !== false ? (opts.playSpeed / 4) + 'x' : tr(opts.playSpeed === 1 ? '{0} step/s' : '{0} steps/s', opts.playSpeed);
    $('pxPlayGlowValue').textContent = opts.playGlow ? (opts.playGlow * 100) + ' ms' : tr('off');
    $('pxPlayback').classList.toggle('px-playing', !!playback);
    showPlaybackPosition();
    queueRender();
  }

  function showPlaybackControls() {
    $('pxPlaySpeed').value = opts.playSpeed;
    $('pxPlayGlow').value = opts.playGlow;
    $('pxPlayDirection').value = opts.playDirection;
    $('pxPlayLoop').checked = !!opts.playLoop;
    $('pxPlayRealtime').checked = opts.playRealtime !== false;   // saved before: on
  }

  // the board plays the open drawing on startup with these settings, also when it is not saved again
  let playbackSendTimer = null;
  function sendPlaybackSettings() {
    clearTimeout(playbackSendTimer);
    playbackSendTimer = setTimeout(() => {
      post('/drawing/playback', {
        speed: opts.playSpeed, realtime: opts.playRealtime ? 1 : 0, loop: opts.playLoop ? 1 : 0,
        direction: ['forward', 'backward', 'pingpong'].indexOf(opts.playDirection),
      }).catch(() => { /* no connection */ });
    }, 500);
  }

  function initPlayback() {
    opts.playSpeed = clamp(Math.round(opts.playSpeed) || 4, 1, 30);
    opts.playGlow = clamp(Math.round(opts.playGlow) || 0, 0, 50);
    if (!['forward', 'backward', 'pingpong'].includes(opts.playDirection)) opts.playDirection = 'forward';
    showPlaybackControls();
    $('pxPlayRealtime').addEventListener('change', e => { opts.playRealtime = e.target.checked; showPlayback(); saveOptions(); queueAutosave(); sendPlaybackSettings(); });
    $('pxPlayToggle').addEventListener('click', togglePlay);
    $('pxPlayStop').addEventListener('click', stopPlayback);
    $('pxPlayPrev').addEventListener('click', () => stepBy(-1));
    $('pxPlayNext').addEventListener('click', () => stepBy(1));
    $('pxPlayFirst').addEventListener('click', () => stepToEnd(false));
    $('pxPlayLast').addEventListener('click', () => stepToEnd(true));
    // an end on the wrong side of the new one goes back to the end of the recording
    $('pxTrimStart').addEventListener('click', () => {
      const last = playback.frames.length - 1, { hi } = trimBounds(last);
      setTrim(playback.pos, hi > playback.pos ? hi : last, last);
    });
    $('pxTrimEnd').addEventListener('click', () => {
      const last = playback.frames.length - 1, { lo } = trimBounds(last);
      setTrim(lo < playback.pos ? lo : 0, playback.pos, last);
    });
    $('pxTrimAll').addEventListener('click', () => { stepFrames.trim = { from: 0, to: 0 }; showTrim(); queueAutosave(); });
    initTrimHandle('pxTrimFrom', false);
    initTrimHandle('pxTrimTo', true);
    $('pxPlayPos').addEventListener('input', e => {
      if (!playback && !startPlayback()) { e.target.value = 0; return; }
      playback.playing = false;
      goToStep(Number(e.target.value));
      showPlayback();
    });
    $('pxPlaySpeed').addEventListener('input', e => { opts.playSpeed = Number(e.target.value); showPlayback(); saveOptions(); queueAutosave(); sendPlaybackSettings(); });
    $('pxPlayGlow').addEventListener('input', e => { opts.playGlow = Number(e.target.value); showPlayback(); saveOptions(); queueAutosave(); });
    $('pxPlayDirection').addEventListener('change', e => { opts.playDirection = e.target.value; if (playback) playback.turned = false; saveOptions(); queueAutosave(); sendPlaybackSettings(); });
    $('pxPlayLoop').addEventListener('change', e => { opts.playLoop = e.target.checked; saveOptions(); queueAutosave(); sendPlaybackSettings(); });
    showPlayback();
  }

  /* ---------------- keys ---------------- */
  function typingIn(target) {
    return target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) && target.type !== 'range' && target.type !== 'checkbox';
  }

  function onKey(event) {
    if (appShown !== 'pixels' || typingIn(event.target) || document.querySelector('.modal[style*="block"]')) return;
    if (playback && !['shift', 'control', 'meta', 'alt'].includes(event.key.toLowerCase())) { stopPlayback(); if (event.key === 'Escape') { event.preventDefault(); return; } }
    const ctrl = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (ctrl) {
      if (key === 'z' && !event.shiftKey) undo();
      else if (key === 'z' && event.shiftKey) {   // on a "last" layer with nothing to redo: its oldest step goes away
        const layer = activeLayer();
        if (!redoStack.length && layer && layer.steps && layer.steps.list.length) lastStepOff();
        else redo();
      } else if (key === 'y') redo();
      else if (key === 's') save();
      else if (key === 'a') selectAll();
      else if (key === 'd') setSelection(null);
      else if (key === 'c') copySelection();
      else if (key === 'x') cutSelection();
      else if (key === 'v') paste(event.shiftKey);   // Shift: on a new layer
      else if (key === 'j' && event.shiftKey) lastChangeToLayer();
      else return;
      event.preventDefault();
      return;
    }
    if (event.altKey) return;
    const arrows = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] };
    if ((key === 'arrowleft' || key === 'arrowright') && tool === 'rotate') {
      event.preventDefault();
      turnBy((key === 'arrowright' ? 1 : -1) * (event.shiftKey ? 15 : 1));
      showOptions();
      return;
    }
    if (key === 'enter' && (tool === 'rotate' || tool === 'scale') && floating) { applyRotation(); event.preventDefault(); return; }
    if (key === 'enter' && tool === 'text' && floating) { commitFloating(); setSelection(null); showOptions(); event.preventDefault(); return; }
    if (arrows[key] && tool === 'move') {
      event.preventDefault();
      const [dx, dy] = arrows[key];
      nudge(dx * (event.shiftKey ? 8 : 1), dy * (event.shiftKey ? 8 : 1));
      return;
    }
    if (key === 'escape' || key === 'enter') { if (selection || floating) { setSelection(null); event.preventDefault(); } return; }
    if (key === 'delete' || key === 'backspace') { if (selection) { clearSelection(); event.preventDefault(); } return; }
    if (key === '[' || key === ']') {
      const which = tool === 'spray' ? 'sprayRadius' : tool === 'distort' ? 'radius' : 'size';
      opts[which] = clamp(opts[which] + (key === ']' ? 1 : -1), which === 'radius' ? 2 : 1, which === 'sprayRadius' ? Math.max(W, H) : MAX_SIZE);
      if (which === 'size') opts.sizes[tool] = opts.size;
      showOptions(); queueRender(); saveOptions();
      event.preventDefault();
      return;
    }
    if (key === 'x') { [front, back] = [back, front]; showColors(); event.preventDefault(); return; }
    // 1 - 9: select layer 1 - 9 (from the bottom, as the list counts them), Shift + 1 - 9: show / hide it
    const digit = /^Digit[1-9]$/.test(event.code) ? Number(event.code.slice(5)) : 0;
    if (digit) {
      event.preventDefault();
      const index = digit - 1;
      if (index >= layers.length) { status(tr(layers.length === 1 ? 'There is no layer {0} ({1} layer).' : 'There is no layer {0} ({1} layers).', digit, layers.length)); return; }
      if (event.shiftKey) {
        commitFloating();
        pushUndo('Layer visibility');
        layers[index].visible = !layers[index].visible;
        changedAll();
        renderLayers();
        status(tr(layers[index].visible ? 'Layer {0} "{1}" shown.' : 'Layer {0} "{1}" hidden.', digit, layers[index].name));
      } else {
        selectLayer(index);
        status(tr('Layer {0} "{1}" selected.', digit, layers[index].name));
      }
      return;
    }
    const t = TOOLS.find(t => t.key === key);
    if (t) { setTool(t.id); event.preventDefault(); }
  }

  /* ---------------- start ---------------- */
  function init() {
    canvas = $('pxCanvas');
    ctx = canvas.getContext('2d');
    loadOptions();
    if (!restoreFromBrowser()) { newDrawing(); savedText = contentText(); }
    buildTools();
    renderPalette();
    renderRecent();
    showColors();
    renderOpenMenu();
    setTool(TOOLS.some(t => t.id === tool) ? tool : 'pencil');
    renderLayers();
    updateUndoButtons();
    initPlayback();
    initPen();

    canvas.addEventListener('pointerdown', pointerDown);
    canvas.addEventListener('pointermove', pointerMove);
    canvas.addEventListener('pointerup', pointerUp);
    canvas.addEventListener('pointercancel', pointerUp);
    canvas.addEventListener('pointerleave', () => { if (!stroke) { hover = null; $('pxCoords').textContent = ''; queueRender(); } });
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', () => { if (appShown === 'pixels') resizeCanvas(); });

    $('pxZoom').addEventListener('change', () => { resizeCanvas(); saveOptions(); });
    $('pxGrid').addEventListener('change', () => { queueRender(); saveOptions(); });
    $('pxMirrorX').addEventListener('change', queueRender);
    $('pxMirrorY').addEventListener('change', queueRender);
    $('pxUndo').addEventListener('click', undo);
    $('pxRedo').addEventListener('click', redo);

    $('pxFront').addEventListener('input', e => { front = fromHex(e.target.value); showColors(); });
    $('pxBack').addEventListener('input', e => { back = fromHex(e.target.value); showColors(); });
    $('pxHex').addEventListener('change', e => { const c = fromHex(e.target.value); if (c) front = c; showColors(); });
    $('pxPick').addEventListener('click', () => setTool('picker'));
    $('pxSwap').addEventListener('click', () => { [front, back] = [back, front]; showColors(); });
    for (const id of ['pxFront', 'pxBack']) $(id).addEventListener('change', saveOptions);

    let opacityUndo = false;
    $('pxOpacity').addEventListener('input', e => {
      if (!opacityUndo) { commitFloating(); pushUndo('Layer opacity'); opacityUndo = true; }
      activeLayer().opacity = Number(e.target.value);
      $('pxOpacityValue').textContent = e.target.value + '%';
      changedAll();
    });
    $('pxOpacity').addEventListener('change', () => { opacityUndo = false; renderLayers(); });
    $('pxLayerAdd').addEventListener('click', addLayer);
    $('pxLayerDup').addEventListener('click', duplicateLayer);
    $('pxLayerDelete').addEventListener('click', deleteLayer);
    $('pxLayerMerge').addEventListener('click', mergeDown);
    $('pxLayerLast').addEventListener('click', lastChangeToLayer);
    $('pxLastSeconds').value = opts.lastSeconds;
    $('pxLastSeconds').addEventListener('change', e => {
      opts.lastSeconds = clamp(Math.round(Number(e.target.value)) || 0, 0, 600);
      e.target.value = opts.lastSeconds;
      saveOptions();
    });
    $('pxLastRemove').value = opts.lastRemove === 'delete' ? 'delete' : 'back';
    $('pxLastRemove').addEventListener('change', e => { opts.lastRemove = e.target.value; saveOptions(); });
    $('pxLayerClear').addEventListener('click', clearSelection);

    $('pxNew').addEventListener('click', () => {
      if (!confirmDiscard()) return;
      commitFloating();
      pushUndo('New drawing');
      markDrawingStart();
      newDrawing();
      fileName = null; fileOnBoard = false; savedText = contentText();
      forgetBoardDrawing();
      changedAll();
      renderLayers();
      status('A new drawing. Undo brings the old one back.');
    });
    $('pxOpen').addEventListener('change', e => { const v = e.target.value; e.target.value = ''; if (v !== '') openFromBoard(v); });
    $('pxSave').addEventListener('click', save);
    $('pxSaveAs').addEventListener('click', saveAs);
    $('pxDelete').addEventListener('click', deleteFromBoard);
    $('pxDownload').addEventListener('change', e => { const v = e.target.value; e.target.value = ''; if (v) download(v); });
    $('pxPngAlpha').addEventListener('input', e => { $('pxPngAlphaValue').textContent = e.target.value; });
    $('pxPngGo').addEventListener('click', downloadPng);
    $('pxOpenFile').addEventListener('click', () => $('pxFile').click());
    $('pxFile').addEventListener('change', e => openFile(e.target));
    // a hidden tab lets the stream go (a phone asleep keeps no socket on the board)
    document.addEventListener('visibilitychange', () => { if (document.hidden) closeStream(); else openStream(); });
    $('pxShow').addEventListener('click', () => { panelShowsDrawing = true; $('pxPanelNote').hidden = true; sendAgain(0, 0, W - 1, H - 1); });

    showApp();
  }

  return { init, applyState, showApp };
})();

PixelEditor.init();
