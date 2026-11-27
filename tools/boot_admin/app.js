'use strict';

/* ------------------------------------------------------------------
   Boot admin: tune the boot screen (intro, star, outro, colors) live on a
   board. tools/boot_admin.py serves this page and passes /api/... on to the
   board (/boot/tune, /boot/show). Nothing is saved on the board; "Bake"
   writes the values into boot_defaults.h.

   The tuned values are also kept in this browser: when the board restarts
   (and is back at its defaults) the page sends them again.

   Opened from a file (file://) or with ?mock the page talks to a mock board.
------------------------------------------------------------------- */

const DIRECTIONS = [[0, 'none'], [1, 'left'], [2, 'right'], [3, 'top'], [4, 'bottom']];
const ms = v => Number(v) >= 1000 ? (Number(v) / 1000).toFixed(2).replace(/\.?0+$/, '') + ' s' : Math.round(v) + ' ms';
const rad = v => Number(v).toFixed(2) + ' rad/s';
const intro = (key) => values => Number(values[key]) !== 0;

// One entry per value of boot_defaults.h (min / max come from there).
const MODULES = [
  { title: 'Intro', items: [
    { key: 'textIntro', label: 'Text from', type: 'segmented', options: DIRECTIONS,
      title: 'The board name and the status lines slide in from this side when the boot screen appears. none = there at once.' },
    { key: 'textIntroMs', label: 'Text time', type: 'range', step: 50, format: ms, showWhen: intro('textIntro'),
      title: 'How long the text takes to slide in (eased in and out).' },
    { key: 'textIntroDelayMs', label: 'Text delay', type: 'range', step: 50, format: ms, showWhen: intro('textIntro'),
      title: 'Time after the boot screen appears before the text starts to move in. Until then it is outside the panels.' },
    { key: 'starIntro', label: 'Star from', type: 'segmented', options: DIRECTIONS,
      title: 'The star slides in from this side (two panels only; it is drawn on the lower one). none = there at once.' },
    { key: 'starIntroMs', label: 'Star time', type: 'range', step: 50, format: ms, showWhen: intro('starIntro'),
      title: 'How long the star takes to slide in (eased in and out).' },
    { key: 'starIntroDelayMs', label: 'Star delay', type: 'range', step: 50, format: ms, showWhen: intro('starIntro'),
      title: 'Time after the boot screen appears before the star starts to move in.' },
  ]},
  { title: 'Boot screen', items: [
    { key: 'brightness', label: 'Brightness', type: 'range', step: 1, unit: '%',
      title: 'Panel brightness while the boot screen is up (hardware dimming). The board\'s own brightness comes back after it.' },
    { key: 'starFrameMs', label: 'Twinkle', type: 'range', step: 1, format: v => Math.round(v) + ' ms',
      title: 'Time between twinkles: the flash, flickering tips and glitter change this often. Spin, pulse and moves always run at 60 fps. Lower = busier.' },
    { key: 'pulseSpeed', label: 'Pulse', type: 'range', step: 0.1, format: rad,
      title: 'How fast the rays grow and shrink (a sine). 0 = they stay at half length.' },
    { key: 'glintEvery', label: 'Flash', type: 'range', step: 1, format: v => Number(v) === 0 ? 'never' : '1 in ' + v,
      title: 'Now and then the rays flash 2 px longer: once in this many twinkle frames. 0 = never.' },
  ]},
  { title: 'Star', items: [
    { key: 'starRays', label: 'Rays', type: 'range', step: 1, format: v => Number(v) === 0 ? 'random' : v,
      title: 'Number of rays. 0 = random per boot (4, 6 or 8).' },
    { key: 'starSize', label: 'Size', type: 'range', step: 1, format: v => Number(v) === 0 ? 'random' : v + ' px',
      title: 'Longest ray in pixels. 0 = random per boot (4 - 12 px).' },
    { key: 'starSparkles', label: 'Glitter', type: 'range', step: 1, format: v => Number(v) < 0 ? 'random' : v + ' px',
      title: 'Single pixels around the star that light up and fade. -1 = random per boot (0 - 16).' },
    { key: 'starSpinRandom', label: 'Random spin per boot', type: 'checkbox',
      title: 'On: a third of the boots stand still, the others turn slowly or faster, either way round. Off: the spin below.' },
    { key: 'starSpin', label: 'Spin', type: 'range', step: 0.01, format: rad, showWhen: values => Number(values.starSpinRandom) === 0,
      title: 'Own turning speed of the star. Negative = the other way round.' },
    { key: 'starOffsetX', label: 'Offset x', type: 'range', step: 1, format: v => (v > 0 ? '+' : '') + v + ' px',
      title: 'Where the star sits on the boot screen: pixels from the middle of the lower panel, + = right. The outro still ends in the middle.' },
    { key: 'starOffsetY', label: 'Offset y', type: 'range', step: 1, format: v => (v > 0 ? '+' : '') + v + ' px',
      title: 'Pixels from the middle of the lower panel, - = up towards the middle of both panels. The outro moves on from there.' },
  ]},
  { title: 'Outro move', items: [
    { key: 'moveMs', label: 'Move', type: 'range', step: 50, format: ms,
      title: 'The star glides to the middle of both panels and grows, the text is pushed out at the top.' },
    { key: 'starGrow', label: 'Grow', type: 'range', step: 1, unit: '%', title: 'How much longer the rays get during the move (the glitter field grows with them).' },
    { key: 'moveSpin', label: 'Move spin', type: 'range', step: 0.1, format: rad,
      title: 'Extra spin halfway through the move (it follows the easing: slow, fastest halfway, back to the own speed).' },
    { key: 'outroBrightness', label: 'Brightness', type: 'range', step: 1, unit: '%',
      title: 'Panel brightness at the end of the move (it rises from the boot screen brightness).' },
  ]},
  { title: 'Outro fade', items: [
    { key: 'holdMs', label: 'Hold', type: 'range', step: 50, format: ms, title: 'The star twinkles in the middle before the fade.' },
    { key: 'spinPauseMs', label: 'Spin pause', type: 'range', step: 50, format: ms,
      title: 'After the move the star turns at its own speed this long, then the extra spin eases in (until the fade).' },
    { key: 'spinAtFade', label: 'Spin at fade', type: 'range', step: 0.5, format: rad, title: 'Extra spin when the fade starts (4 rad/s = about 2 turns in 3 s).' },
    { key: 'spinEnd', label: 'Spin at end', type: 'range', step: 0.5, format: rad, title: 'Extra spin at the end of the fade; it grows evenly up to this.' },
    { key: 'fadeMs', label: 'Fade', type: 'range', step: 50, format: ms, title: 'The star fades out by the panel dimming, the last bit by pixels dropping out.' },
    { key: 'fadeGamma', label: 'Curve', type: 'range', step: 0.05, format: v => Number(v).toFixed(2),
      title: 'light = (1 - time) ^ curve. 1 = straight (looks like it drops at the end), 2.5 = even to the eye, higher = drops early.' },
    { key: 'dimFloor', label: 'Dim floor', type: 'range', step: 1, format: v => v + ' / 256',
      title: 'Lowest hardware dimming step used. Below it the pixels drop out by an 8x8 dither pattern. Higher = the dither part starts earlier.' },
  ]},
  { title: 'Waiting for pixels', items: [
    { key: 'waitingOn', label: 'Show after the outro', type: 'checkbox',
      title: 'On: after the outro "waiting for pixels" pulses on the top panel (built-in 5x7 font, boot color) until a pictch plays; it comes back after Stop. Off: the panels stay black.' },
    { key: 'waitingDelayMs', label: 'Delay', type: 'range', step: 50, format: ms, showWhen: v => Number(v.waitingOn) !== 0,
      title: 'Black after the outro before the text fades in.' },
    { key: 'waitingFadeInMs', label: 'Fade in', type: 'range', step: 50, format: ms, showWhen: v => Number(v.waitingOn) !== 0,
      title: 'The text fades in from black to the bright end of the pulse.' },
    { key: 'waitingPulseMs', label: 'Pulse', type: 'range', step: 100, format: v => Number(v) === 0 ? 'steady' : ms(v), showWhen: v => Number(v.waitingOn) !== 0,
      title: 'One pulse: bright - dim - bright (a cosine, even to the eye on the outro curve). 0 = steady, no pulse.' },
    { key: 'waitingMax', label: 'Bright', type: 'range', step: 1, unit: '%', showWhen: v => Number(v.waitingOn) !== 0,
      title: 'Panel brightness at the bright end of the pulse (hardware dimming).' },
    { key: 'waitingMin', label: 'Dim', type: 'range', step: 1, unit: '%', showWhen: v => Number(v.waitingOn) !== 0,
      title: 'Panel brightness at the dim end. 0 = it fades out fully (below Dim floor by dithering). Uses Curve and Dim floor of Outro fade.' },
  ]},
];

const USE_MOCK = location.protocol === 'file:' || new URLSearchParams(location.search).has('mock');
const STORE_KEY = 'bootAdmin:values';

let defaults = { tune: {}, palette: [], mixedPercent: 20 };   // boot_defaults.h
let tune = {};            // current values (this page's truth, sent to the board)
let palette = [];         // [{name, color}]
let mixedPercent = 20;
let board = null;         // last answer of the board
let lastEditAt = 0;
let colorsText = 0;
let previewName = '';     // boot color tried on the panels (not saved), '' = the board's own
let waitMs = 1500;
const controls = {};      // key -> { input, valueLabel, label, def, row }

/* ---------------- talking to the tool / board ---------------- */

async function request(method, path, body) {
  if (USE_MOCK) return mockRequest(method, path, body || {});
  const response = await fetch(path, method === 'GET' ? {} : { method, body: JSON.stringify(body || {}) });
  const data = await response.json().catch(() => ({ ok: false, error: 'no answer' }));
  if (!response.ok || data.ok === false) throw new Error(data.error || ('error ' + response.status));
  return data;
}
const get = path => request('GET', path);
const post = (path, body) => request('POST', path, body);

// Changes go out 120 ms after the last one, one request at a time.
let pendingTune = {};
let palettePending = false;
let flushTimer = null;
let inFlight = false;

function queueTune(key, value) {
  tune[key] = value;
  pendingTune[key] = value;
  changed();
}

function queuePalette() {
  palettePending = true;
  changed();
}

function changed() {
  lastEditAt = Date.now();
  storeValues();
  renderEdited();
  renderTimeline();
  clearTimeout(flushTimer);
  flushTimer = setTimeout(flush, 120);
}

async function flush() {
  if (inFlight) { clearTimeout(flushTimer); flushTimer = setTimeout(flush, 60); return; }
  const body = {};
  if (Object.keys(pendingTune).length) body.tune = pendingTune;
  if (palettePending) { body.palette = palette; body.mixedPercent = mixedPercent; body.previewColor = previewName; }
  pendingTune = {};
  palettePending = false;
  if (!Object.keys(body).length) return;
  inFlight = true;
  try {
    board = await post('/api/boot/tune', body);
    setError('colorError', '');
    showBoard();
  } catch (e) {
    if (body.palette) setError('colorError', e.message);
    else setError('panelError', e.message);
  } finally { inFlight = false; }
}

function sendAll() {
  pendingTune = Object.assign({}, tune);
  palettePending = true;
  return flush();
}

function setError(id, text) { document.getElementById(id).textContent = text || ''; }

/* ---------------- kept in this browser ---------------- */

function storeValues() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify({ tune, palette, mixedPercent })); } catch (e) {}
}

function storedValues() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { return null; }
}

/* ---------------- building the controls ---------------- */

function element(tag, className, html) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (html !== undefined) el.innerHTML = html;
  return el;
}

function buildControls() {
  const container = document.getElementById('controls');
  container.replaceChildren();
  for (const mod of MODULES) {
    const group = element('div', 'control-group');
    group.appendChild(element('h2', '', mod.title));
    for (const def of mod.items) group.appendChild(buildControl(def));
    container.appendChild(group);
  }
}

function range(key) {
  const d = defaults.tune[key] || { min: 0, max: 100 };
  return d;
}

function buildControl(def) {
  if (def.type === 'checkbox') {
    const row = element('div', 'checkbox-container');
    const label = element('label', 'checkbox-label');
    label.title = def.title || '';
    const input = element('input');
    input.type = 'checkbox';
    input.onchange = () => { queueTune(def.key, input.checked ? 1 : 0); updateVisibility(); };
    label.append(input, document.createTextNode(def.label));
    row.appendChild(label);
    controls[def.key] = { input, label, def, row };
    return row;
  }
  if (def.type === 'segmented') {
    const row = element('div', 'segmented');
    const label = element('span', 'slider-label', def.label);
    label.title = def.title || '';
    row.appendChild(label);
    const input = { value: 0 };
    for (const [value, text] of def.options) {
      const button = element('button', 'btn-io btn-sm', text);
      button.type = 'button';
      button.dataset.value = value;
      button.title = def.title || '';
      button.onclick = () => { input.value = value; showSegmented(def.key); queueTune(def.key, value); updateVisibility(); };
      row.appendChild(button);
    }
    controls[def.key] = { input, label, def, row };
    return row;
  }
  const row = element('div', 'slider-container');
  const label = element('span', 'slider-label', def.label);
  label.title = def.title || '';
  const input = element('input');
  input.type = 'range';
  const r = range(def.key);
  input.min = r.min;
  input.max = r.max;
  input.step = def.step || 1;
  input.title = def.title || '';
  const valueLabel = element('span', 'slider-value');
  input.oninput = () => {
    valueLabel.textContent = formatValue(def, Number(input.value));
    queueTune(def.key, Number(input.value));
    if (def.key.endsWith('IntroMs') || def.key.endsWith('DelayMs')) updateVisibility();
  };
  row.append(label, input, valueLabel);
  controls[def.key] = { input, valueLabel, label, def, row };
  return row;
}

function formatValue(def, value) {
  if (def.format) return def.format(value);
  return value + (def.unit || '');
}

function showSegmented(key) {
  const { input, row } = controls[key];
  for (const button of row.querySelectorAll('button')) button.classList.toggle('active', Number(button.dataset.value) === Number(input.value));
}

function showValue(key, value) {
  const c = controls[key];
  if (!c || value === undefined) return;
  if (document.activeElement === c.input) return;   // never under the finger
  if (c.def.type === 'checkbox') c.input.checked = Number(value) === 1;
  else c.input.value = value;
  if (c.def.type === 'segmented') showSegmented(key);
  if (c.valueLabel) c.valueLabel.textContent = formatValue(c.def, Number(value));
}

function updateVisibility() {
  for (const key in controls) {
    const { row, def } = controls[key];
    if (def.showWhen) row.hidden = !def.showWhen(tune);
  }
}

function showAllValues() {
  for (const key in controls) showValue(key, tune[key]);
  updateVisibility();
  renderColors();
  renderEdited();
  renderTimeline();
}

/* ---------------- edited against boot_defaults.h ---------------- */

const same = (a, b) => Math.abs(Number(a) - Number(b)) < 1e-6;
const samePalette = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function renderEdited() {
  const changedKeys = [];
  for (const key in controls) {
    const d = defaults.tune[key];
    const edited = d !== undefined && !same(tune[key], d.value);
    controls[key].label.classList.toggle('edited', edited);
    if (edited) changedKeys.push(key + ' ' + numberText(d.value) + ' -> ' + numberText(tune[key]));
  }
  const paletteEdited = !samePalette(palette, defaults.palette);
  const mixedEdited = mixedPercent !== defaults.mixedPercent;
  document.getElementById('mixedLabel').classList.toggle('edited', mixedEdited);
  if (paletteEdited) changedKeys.push('colors (' + defaults.palette.length + ' -> ' + palette.length + ')');
  if (mixedEdited) changedKeys.push('mixed ' + defaults.mixedPercent + '% -> ' + mixedPercent + '%');
  document.getElementById('changedList').textContent = changedKeys.length ? 'Tuned: ' + changedKeys.join(', ') : '';
  // the Defaults module heading: a dot for edited values
  const heading = document.getElementById('changedList').closest('.control-group').querySelector('h2');
  heading.classList.toggle('dirty', changedKeys.length > 0);
}

function numberText(v) { return String(Math.round(Number(v) * 1000) / 1000); }

/* ---------------- timeline of one loop round ---------------- */

function renderTimeline() {
  const t = k => Math.max(0, Number(tune[k]) || 0);
  let introEnd = 0;
  if (Number(tune.textIntro)) introEnd = Math.max(introEnd, t('textIntroDelayMs') + t('textIntroMs'));
  if (Number(tune.starIntro)) introEnd = Math.max(introEnd, t('starIntroDelayMs') + t('starIntroMs'));
  const waiting = Number(tune.waitingOn) ? t('waitingDelayMs') + t('waitingFadeInMs') + 2 * Math.max(t('waitingPulseMs'), 1000) : 0;
  const parts = [['intro', introEnd], ['wait', waitMs], ['move', t('moveMs')], ['hold', t('holdMs')], ['fade', t('fadeMs')], ['waiting', waiting], ['black', 1000]]
    .filter(p => p[1] > 0);
  const total = parts.reduce((s, p) => s + p[1], 0);
  const html = parts.map(([name, v]) => "<div style='flex: " + v + " 1 0' title='" + name + ' ' + ms(v) + "'>" + name + '</div>').join('');
  const box = document.getElementById('timeline');
  if (box.dataset.html !== html) { box.dataset.html = html; box.innerHTML = html; }
  document.getElementById('timelineLegend').textContent =
    parts.map(([name, v]) => name + ' ' + ms(v)).join(' · ') + ' = ' + ms(total) + ' per loop round';
}

/* ---------------- boot colors ---------------- */

// The CSS web colors: typing one as a name sets its color; a color picked that
// is one of them gets its name, any other gets its r-g-b values (255-51-102).
const WEB_COLOR_NAMES = ('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown ' +
  'burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray ' +
  'darkgreen darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray ' +
  'darkturquoise darkviolet deeppink deepskyblue dimgray dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite ' +
  'gold goldenrod gray green greenyellow honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen ' +
  'lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightpink lightsalmon lightseagreen ' +
  'lightskyblue lightslategray lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue ' +
  'mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue ' +
  'mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen ' +
  'paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue ' +
  'saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray snow springgreen steelblue tan teal ' +
  'thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen').split(' ');
const webColorHex = {};    // name -> #rrggbb (the browser knows the values)
const webColorByHex = {};  // #rrggbb -> first name (aqua before cyan, fuchsia before magenta)
{
  const ctx = document.createElement('canvas').getContext('2d');
  for (const name of WEB_COLOR_NAMES) {
    ctx.fillStyle = '#000000';
    ctx.fillStyle = name;
    webColorHex[name] = ctx.fillStyle;
    if (!webColorByHex[ctx.fillStyle]) webColorByHex[ctx.fillStyle] = name;
  }
}

// the name for a picked color: its web color name, else r-g-b; a number
// after it when another color already has that name
function nameForColor(hex, index) {
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  const base = webColorByHex[hex.toLowerCase()] || r + '-' + g + '-' + b;
  let name = base;
  for (let n = 2; palette.some((o, j) => j !== index && o.name === name); n++) name = base + n;
  return name;
}

function renderColors() {
  const list = document.getElementById('colorList');
  if (list.contains(document.activeElement)) return;   // typing a name: not now
  list.replaceChildren();
  palette.forEach((c, i) => {
    const row = element('div', 'boot-color');
    row.classList.toggle('is-board', shownColor() === c.name);
    const swatch = element('div', 'color-preview');
    swatch.style.background = c.color;
    swatch.title = 'Pick the color (' + c.color + ')';
    const picker = element('input');
    picker.type = 'color';
    picker.value = c.color;
    picker.oninput = () => {
      c.color = picker.value;
      const was = c.name;
      c.name = nameForColor(c.color, i);
      if (previewName === was) previewName = c.name;   // the preview follows its color
      name.value = c.name;
      swatch.style.background = c.color;
      sample.style.color = c.color;
      sample.textContent = c.name;
      setError('colorError', '');
      queuePalette();
    };
    swatch.appendChild(picker);
    const name = element('input');
    name.type = 'text';
    name.value = c.name;
    name.maxLength = 23;
    name.spellcheck = false;
    name.title = 'Name of the color: a-z, 0-9 and -, up to 23. A web color name (tomato, skyblue ...) sets that color. The board and flash.py use the name.';
    name.oninput = () => {
      const clean = name.value.toLowerCase().replace(/[^a-z0-9-]/g, '');
      if (clean !== name.value) name.value = clean;
      const taken = palette.some((o, j) => j !== i && o.name === clean);
      if (!clean || clean === 'mixed' || taken) { setError('colorError', 'Color ' + (i + 1) + ': ' + (taken ? 'the name is taken' : 'needs a name (not mixed)')); return; }
      setError('colorError', '');
      if (previewName === c.name) previewName = clean;
      c.name = clean;
      sample.textContent = clean;
      if (webColorHex[clean]) {   // a web color: its color
        c.color = webColorHex[clean];
        picker.value = c.color;
        swatch.style.background = c.color;
        sample.style.color = c.color;
      }
      queuePalette();
    };
    name.onblur = () => renderColors();
    const sample = element('div', 'sample');
    sample.textContent = c.name;
    sample.style.color = c.color;
    sample.title = 'Click: the boot screen in this color on the panels (not saved)';
    sample.onclick = () => previewColor(c.name);
    const remove = element('span', 'item-delete', '&times;');
    remove.title = 'Remove this color';
    remove.onclick = () => {
      if (palette.length <= 1) { setError('colorError', 'At least one color stays.'); return; }
      palette.splice(i, 1);
      queuePalette();
      renderColors();
    };
    row.append(swatch, name, sample, remove);
    list.appendChild(row);
  });
  // mixed: every pixel one of them
  const row = element('div', 'boot-color mixed');
  row.classList.toggle('is-board', shownColor() === 'mixed');
  const sample = element('div', 'sample');
  sample.innerHTML = 'mixed'.split('').map((ch, i) => "<span style='color:" + (palette[i % palette.length] || {}).color + "'>" + ch + '</span>').join('');
  sample.title = 'mixed: every pixel one of the colors (fixed by its place). Click: the boot screen in mixed (not saved)';
  sample.onclick = () => previewColor('mixed');
  const label = element('span', 'slider-label', 'mixed');
  label.style.flex = '0 0 34px';
  label.style.minWidth = '34px';
  const spacer = element('div');
  spacer.style.flex = '1';
  row.append(label, spacer, sample, element('span', 'item-delete', ''));
  list.appendChild(row);

  const max = (board && board.paletteMax) || 12;
  const add = document.getElementById('addColor');
  add.disabled = palette.length >= max;
  add.title = palette.length >= max ? 'At most ' + max + ' colors' : 'One more boot color (up to ' + max + '). flash.py picks among all of them.';
  showMixed();
  renderBoardColor();
}

function showMixed() {
  const input = document.getElementById('mixedPercent');
  if (document.activeElement !== input) input.value = mixedPercent;
  document.getElementById('mixedValue').textContent = mixedPercent + '%';
}

function addColor() {
  // a random web color that is not in the list yet (bright enough for the panels)
  const free = WEB_COLOR_NAMES.filter(n => !palette.some(c => c.name === n || c.color === webColorHex[n])
    && !/black|dark|gray|grey|navy|maroon|midnight|indigo/.test(n));
  const name = free[Math.floor(Math.random() * free.length)] || 'white';
  palette.push({ name: nameForColor(webColorHex[name], -1), color: webColorHex[name] });
  queuePalette();
  renderColors();
}

function mixedChanged() {
  mixedPercent = Number(document.getElementById('mixedPercent').value);
  showMixed();
  queuePalette();
}

function setColorsText(value) {
  colorsText = value;
  for (const b of document.querySelectorAll('#colorsTextRow button')) b.classList.toggle('active', Number(b.dataset.value) === value);
  if (board && board.test === 'colors') post('/api/boot/show', showBody('colors')).catch(e => setError('panelError', e.message));
}

async function colorsPage(step) {
  const page = Math.max(0, ((board && board.colorsPage) || 0) + step);
  try { await post('/api/boot/show', showBody('colors', { page })); await refresh(true); } catch (e) { setError('panelError', e.message); }
}

// the color the boot screen shows during a test: the one tried, else the board's own
function shownColor() { return previewName || (board ? board.bootColor : ''); }

function builtinColors() {
  // the colors the board's firmware was built with (boot_defaults.h may be baked since)
  return (board && board.builtinColors) || defaults.palette.map(c => c.name);
}

// Choosing a color shows the boot screen in it at once (not saved, no restart).
// Only the firmware's built-in colors can be saved on a board: after its restart
// it checks the color against those (others: it picks a new one).
function renderBoardColor() {
  const select = document.getElementById('boardColor');
  if (document.activeElement === select) return;
  const names = builtinColors().concat('mixed');
  const extra = palette.map(c => c.name).filter(n => !names.includes(n));
  select.replaceChildren(...names.map(n => new Option(n, n)), ...extra.map(n => new Option(n + ' (bake + flash to save)', n)));
  select.value = shownColor();
}

async function previewColor(name) {
  previewName = name === (board && board.bootColor) ? '' : name;
  document.getElementById('boardColor').value = name;
  setError('colorError', '');
  try {
    board = await post('/api/boot/tune', { previewColor: previewName });
    if (!['screen', 'loop', 'outro'].includes(board.test)) await showTest('screen');
    else showBoard();
  } catch (e) { setError('colorError', e.message); }
  renderColors();
}

async function saveBoardColor() {
  const color = document.getElementById('boardColor').value;
  if (!builtinColors().concat('mixed').includes(color)) {
    setError('colorError', '"' + color + '" is not in this board\'s firmware yet: bake, flash, then save. Until then it can only be tried.');
    return;
  }
  if (!confirm('Save "' + color + '" as this board\'s boot color? The board restarts (about 10 s); the tuned values are sent again when it is back.')) return;
  try {
    await post('/api/board-color', { bootColor: color });
    previewName = '';
    setStatus('Board restarts with boot color ' + color + ' - waiting for it.');
  } catch (e) { setError('colorError', e.message); }
}

/* ---------------- test modes on the panels ---------------- */

function showBody(mode, extra) {
  return Object.assign({ mode, font: document.getElementById('testFont').value, waitMs, colorsText }, extra || {});
}

async function showTest(mode) {
  await flush();
  try {
    await post('/api/boot/show', showBody(mode));
    setError('panelError', '');
    await refresh(true);
  } catch (e) { setError('panelError', e.message); }
}

async function newStar() {
  const mode = board && ['screen', 'loop'].includes(board.test) ? board.test : 'screen';
  try { await post('/api/boot/show', showBody(mode, { newStar: true })); await refresh(true); } catch (e) { setError('panelError', e.message); }
}

function testFontChanged() {
  try { localStorage.setItem('bootAdmin:font', document.getElementById('testFont').value); } catch (e) {}
  if (board && board.test !== 'off') showTest(board.test);   // a new font starts the round again
}

function waitChanged() {
  waitMs = Number(document.getElementById('waitMs').value);
  document.getElementById('waitValue').textContent = ms(waitMs);
  renderTimeline();
  clearTimeout(waitChanged.timer);
  waitChanged.timer = setTimeout(() => {
    if (board && ['loop', 'outro'].includes(board.test)) post('/api/boot/show', showBody(board.test)).catch(() => {});
  }, 300);
}

let statusOverride = '';
function setStatus(text) { statusOverride = text; showBoard(); }

function showBoard() {
  const status = document.getElementById('status');
  for (const b of document.querySelectorAll('#testButtons button[data-mode]')) b.classList.toggle('active', !!board && board.test === b.dataset.mode);
  if (!board) { status.innerHTML = "<span class='bad'>" + (statusOverride || 'The board does not answer.') + '</span>'; return; }
  const s = board.star || {};
  const texts = {
    off: 'No test - the panels show the drawing (or are dark).',
    screen: 'Boot screen held - every change shows at once.',
    outro: 'Outro once, then back to the drawing.',
    loop: 'Loop running: boot screen, intro, wait, outro, waiting for pixels, black, again.',
    waiting: '"waiting for pixels" held - every change shows at once.',
    colors: palette.length + ' colors + mixed on the panels' + (board.colorsPages > 1 ? ' - page ' + (board.colorsPage + 1) + ' of ' + board.colorsPages : '') + '.',
  };
  let text = statusOverride || texts[board.test] || board.test;
  if (previewName && ['screen', 'loop', 'outro'].includes(board.test)) text += ' Trying boot color ' + previewName + ' (not saved; the board\'s own: ' + board.bootColor + ').';
  text += ' Star now: ' + s.rays + ' rays, ' + s.size + ' px, ' + s.sparkles + ' glitter, spin ' + Number(s.spin).toFixed(2) + ' rad/s.';
  status.textContent = text;
  document.getElementById('pageRow').hidden = !(board.colorsPages > 1);
  document.getElementById('pageText').textContent = 'page ' + ((board.colorsPage || 0) + 1) + ' of ' + (board.colorsPages || 1);
  for (const row of document.querySelectorAll('.boot-color')) {
    const name = row.classList.contains('mixed') ? 'mixed' : (row.querySelector('input[type=text]') || {}).value;
    row.classList.toggle('is-board', shownColor() === name);
  }
}

/* ---------------- state from the board ---------------- */

const tuneOf = b => b.tune || {};
function boardIsAtDefaults(b) {
  return Object.keys(defaults.tune).every(k => same(tuneOf(b)[k], defaults.tune[k].value))
    && samePalette(b.palette, defaults.palette) && b.mixedPercent === defaults.mixedPercent;
}
function boardHasOurValues(b) {
  return Object.keys(tune).every(k => same(tuneOf(b)[k], tune[k])) && samePalette(b.palette, palette) && b.mixedPercent === mixedPercent;
}

// Polls the board. Its values differ from ours: if it is back at the defaults it
// restarted (ours go out again), otherwise someone else tuned it (we take those).
async function refresh(force) {
  if (!force && (Date.now() - lastEditAt < 3000 || inFlight)) return;
  let answer;
  try { answer = await get('/api/boot'); } catch (e) {
    board = null;
    showBoard();
    setError('panelError', e.message);
    return;
  }
  const wasOffline = !board;
  board = answer;
  setError('panelError', '');
  if (statusOverride && wasOffline) statusOverride = '';
  if (!boardHasOurValues(board) && !inFlight && Date.now() - lastEditAt >= 3000) {
    const ours = !(Object.keys(defaults.tune).every(k => same(tune[k], defaults.tune[k].value))
      && samePalette(palette, defaults.palette) && mixedPercent === defaults.mixedPercent);
    // not tuned since its start (restarted): our values go out again
    const restarted = board.tuned === undefined ? boardIsAtDefaults(board) : !board.tuned;
    if (restarted && ours) {
      statusOverride = '';
      await sendAll();
      setStatus('The board was at its defaults (restarted?) - the tuned values were sent again.');
      setTimeout(() => { statusOverride = ''; showBoard(); }, 5000);
    } else {
      tune = Object.assign({}, tuneOf(board));
      palette = board.palette.map(c => ({ name: c.name, color: c.color }));
      mixedPercent = board.mixedPercent;
      storeValues();
      showAllValues();
    }
  }
  showBoard();
}

async function start() {
  let info;
  try { info = await get('/api/info'); } catch (e) { document.getElementById('boardLine').textContent = 'the tool does not answer: ' + e.message; return; }
  defaults = info.defaults;
  document.getElementById('boardLine').textContent = (USE_MOCK ? 'mock board' : info.host) + '  ·  boot_defaults.h';
  const font = document.getElementById('testFont');
  font.replaceChildren(...info.fonts.map(([v, t]) => new Option(t, v)));
  for (const key of Object.keys(defaults.tune)) tune[key] = defaults.tune[key].value;
  palette = defaults.palette.map(c => Object.assign({}, c));
  mixedPercent = defaults.mixedPercent;
  const stored = storedValues();
  if (stored) {
    Object.assign(tune, stored.tune || {});   // missing keys (older page): the defaults
    if (Array.isArray(stored.palette) && stored.palette.length) palette = stored.palette;
    if (typeof stored.mixedPercent === 'number') mixedPercent = stored.mixedPercent;
  }
  buildControls();
  initCollapsibleModules();
  showAllValues();
  setColorsText(0);
  await refresh(true);
  if (board) {
    previewName = board.previewColor || '';   // a color tried before this page was opened
    let savedFont = null;
    try { savedFont = localStorage.getItem('bootAdmin:font'); } catch (e) {}
    font.value = savedFont || board.bootFont || 'default';
    if (!font.value) font.value = 'default';
    showAllValues();
  }
  setInterval(() => { if (!document.hidden) refresh(false); }, 3000);
}

/* ---------------- bake / reset ---------------- */

async function bakeDefaults() {
  await flush();
  if (!confirm('Write the tuned values and the ' + palette.length + ' colors into boot_defaults.h? Flash the boards afterwards to give them the new defaults.')) return;
  const note = document.getElementById('bakeNote');
  try {
    const reply = await post('/api/bake', { tune, palette, mixedPercent });
    defaults = reply.defaults;
    note.textContent = reply.changed.length
      ? 'Written: ' + reply.changed.join(', ') + '. Next: python3 tools/flash.py (every board) - commit boot_defaults.h.'
      : 'Nothing to write - boot_defaults.h already has these values.';
    renderEdited();
    renderColors();
  } catch (e) { note.textContent = 'Not written: ' + e.message; }
}

async function resetToDefaults() {
  if (!confirm('Send the values of boot_defaults.h to the board (all tuning here is lost)?')) return;
  for (const key of Object.keys(defaults.tune)) tune[key] = defaults.tune[key].value;
  palette = defaults.palette.map(c => Object.assign({}, c));
  mixedPercent = defaults.mixedPercent;
  storeValues();
  showAllValues();
  await sendAll();
}

/* ---------------- collapsible modules (remembered in this browser) ---------------- */

function initCollapsibleModules() {
  for (const group of document.querySelectorAll('.control-group')) {
    const heading = group.querySelector(':scope > h2');
    if (!heading || heading.classList.contains('collapsible-header')) continue;
    const key = 'uiCollapsed:' + heading.textContent.trim();
    heading.classList.add('collapsible-header');
    heading.insertBefore(element('span', 'collapse-indicator'), heading.firstChild);
    try { if (localStorage.getItem(key) === '1') group.classList.add('collapsed'); } catch (e) {}
    heading.addEventListener('click', () => {
      const collapsed = group.classList.toggle('collapsed');
      try { localStorage.setItem(key, collapsed ? '1' : '0'); } catch (e) {}
    });
  }
}

/* ---------------- settings: theme and board ---------------- */

const PARTNER_THEMES = ['candy', 'sorbet', 'paper', 'ocean', 'sunset', 'phosphor'];
let themePref = 'dark';
try { themePref = localStorage.getItem('uiTheme') || 'dark'; } catch (e) {}
if (!['dark', 'light', 'auto', ...PARTNER_THEMES].includes(themePref)) themePref = 'dark';
const systemIsLight = matchMedia('(prefers-color-scheme: light)');

function applyTheme() {
  if (PARTNER_THEMES.includes(themePref)) { document.documentElement.dataset.theme = themePref; return; }
  const light = themePref === 'light' || (themePref === 'auto' && systemIsLight.matches);
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
}
function setTheme(pref) {
  themePref = pref;
  try { localStorage.setItem('uiTheme', pref); } catch (e) {}
  applyTheme();
}
systemIsLight.addEventListener('change', applyTheme);
applyTheme();

function openSettings() {
  document.getElementById('themeSelect').value = themePref;
  document.getElementById('boardHost').value = (document.getElementById('boardLine').textContent.split('  ')[0] || '').replace('mock board', '');
  setError('settingsError', '');
  openModal('settingsModal');
}

async function switchBoard() {
  const host = document.getElementById('boardHost').value.trim();
  if (!host) { setError('settingsError', 'Enter the board, e.g. bright3479.local'); return; }
  try {
    await post('/api/board', { host, user: document.getElementById('boardUser').value.trim(), password: document.getElementById('boardPassword').value });
  } catch (e) { setError('settingsError', e.message); return; }
  document.getElementById('boardLine').textContent = host + '  ·  boot_defaults.h';
  closeModal('settingsModal');
  board = null;
  await refresh(true);
  if (board && !boardHasOurValues(board)) await sendAll();   // the new board gets the values of this page
}

function openModal(id) { document.getElementById(id).classList.add('open'); }
function closeModal(id) { document.getElementById(id).classList.remove('open'); }
document.addEventListener('mousedown', event => { if (event.target.classList.contains('modal')) closeModal(event.target.id); });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') for (const modal of document.querySelectorAll('.modal.open')) closeModal(modal.id);
});

/* ---------------- mock board (file:// or ?mock) ---------------- */

const MOCK_DEFAULTS = {
  tune: {
    brightness: [60, 1, 100], textIntro: [0, 0, 4], textIntroMs: [800, 0, 5000], textIntroDelayMs: [0, 0, 5000],
    starIntro: [0, 0, 4], starIntroMs: [800, 0, 5000], starIntroDelayMs: [400, 0, 5000],
    starFrameMs: [83, 20, 500], pulseSpeed: [2.4, 0, 10], glintEvery: [9, 0, 50], starRays: [0, 0, 12], starSize: [0, 0, 24],
    starSparkles: [-1, -1, 16], starSpinRandom: [1, 0, 1], starSpin: [0.25, -2, 2], starOffsetX: [0, -32, 32], starOffsetY: [-4, -32, 32], moveMs: [2000, 0, 10000], holdMs: [600, 0, 5000],
    fadeMs: [1000, 50, 10000], moveSpin: [1.3, 0, 10], spinPauseMs: [200, 0, 5000], spinAtFade: [4, 0, 30], spinEnd: [8, 0, 30],
    fadeGamma: [2.5, 0.5, 5], dimFloor: [2, 1, 32], outroBrightness: [100, 1, 100], starGrow: [30, 0, 200],
    waitingOn: [1, 0, 1], waitingDelayMs: [500, 0, 10000], waitingFadeInMs: [1500, 0, 10000], waitingPulseMs: [3000, 0, 20000],
    waitingMin: [4, 0, 100], waitingMax: [30, 1, 100],
  },
  palette: [{ name: 'white', color: '#ffffff' }, { name: 'blue', color: '#0000ff' }, { name: 'forest', color: '#228b22' }, { name: 'gold', color: '#ffd700' }],
  mixedPercent: 10,
};
const mock = { tune: {}, palette: [], mixedPercent: 10, test: 'off', page: 0, star: { rays: 6, size: 9, sparkles: 12, spin: 0.25 }, bootColor: 'blue' };

function mockDefaults() {
  const tuneDefaults = {};
  for (const [k, [value, min, max]] of Object.entries(MOCK_DEFAULTS.tune)) tuneDefaults[k] = { value, min, max };
  return { tune: tuneDefaults, palette: MOCK_DEFAULTS.palette.map(c => Object.assign({}, c)), mixedPercent: MOCK_DEFAULTS.mixedPercent };
}
function mockReset() {
  for (const [k, [value]] of Object.entries(MOCK_DEFAULTS.tune)) mock.tune[k] = value;
  mock.palette = MOCK_DEFAULTS.palette.map(c => Object.assign({}, c));
  mock.mixedPercent = MOCK_DEFAULTS.mixedPercent;
}
mockReset();
let mockBaked = mockDefaults();

function mockBoot() {
  const pages = Math.ceil((mock.palette.length + 1) / 8);
  return { tune: Object.assign({}, mock.tune), palette: mock.palette.map(c => Object.assign({}, c)), mixedPercent: mock.mixedPercent,
    paletteMax: 12, tuned: !!mock.tuned, builtinColors: MOCK_DEFAULTS.palette.map(c => c.name), star: mock.star, test: mock.test, colorsPage: Math.min(mock.page, pages - 1), colorsPages: pages,
    bootColor: mock.bootColor, previewColor: mock.previewColor || '', bootFont: 'default', hostname: 'bright3479' };
}

async function mockRequest(method, path, body) {
  await new Promise(resolve => setTimeout(resolve, 40));
  switch (path) {
    case '/api/info': return { host: 'mock', mock: true, defaults: mockBaked,
      fonts: [['default', 'default 5x7'], ['tomthumb', 'tom thumb 3x5'], ['silkscreen', 'silkscreen'], ['pressstart', 'press start 8x8']] };
    case '/api/boot': return mockBoot();
    case '/api/boot/tune':
      if (body.palette) {
        if (body.palette.length < 1 || body.palette.length > 12) throw new Error('palette: 1 to 12 colors');
        mock.palette = body.palette.map(c => Object.assign({}, c));
      }
      if (body.tune) for (const k in body.tune) if (k in mock.tune) {
        const [, lo, hi] = MOCK_DEFAULTS.tune[k];
        mock.tune[k] = Math.min(hi, Math.max(lo, Number(body.tune[k])));
      }
      if (typeof body.mixedPercent === 'number') mock.mixedPercent = body.mixedPercent;
      if (typeof body.previewColor === 'string') mock.previewColor = body.previewColor;
      mock.tuned = true;
      return Object.assign({ ok: true }, mockBoot());
    case '/api/boot/show':
      if (!['off', 'screen', 'outro', 'loop', 'colors', 'waiting'].includes(body.mode)) throw new Error('mode: off, screen, outro, loop, colors or waiting');
      mock.test = body.mode;
      if (typeof body.page === 'number') mock.page = Math.max(0, body.page);
      if (body.newStar) mock.star = { rays: [4, 6, 8][Math.floor(Math.random() * 3)], size: 4 + Math.floor(Math.random() * 9), sparkles: Math.floor(Math.random() * 17), spin: 0 };
      return { ok: true };
    case '/api/bake': {
      const changed = Object.keys(body.tune).filter(k => mockBaked.tune[k] && !same(mockBaked.tune[k].value, body.tune[k]));
      for (const k of changed) mockBaked.tune[k].value = body.tune[k];
      if (!samePalette(mockBaked.palette, body.palette)) changed.push('palette');
      mockBaked.palette = body.palette.map(c => Object.assign({}, c));
      if (mockBaked.mixedPercent !== body.mixedPercent) changed.push('mixedPercent');
      mockBaked.mixedPercent = body.mixedPercent;
      return { ok: true, changed, defaults: JSON.parse(JSON.stringify(mockBaked)) };
    }
    case '/api/board-color': mock.bootColor = body.bootColor; mockReset(); mock.tuned = false; return { ok: true };   // "restarts": back at the defaults
    case '/api/board': return { ok: true, host: body.host };
    default: throw new Error('unknown ' + path);
  }
}

start();
