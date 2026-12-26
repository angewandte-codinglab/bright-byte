'use strict';

/* ------------------------------------------------------------------
   Matrix web interface.
   The Dither and Global Settings controls are described in the list below,
   that part of the page is built from it.
   target 'settings' = visual settings (the content brightness, kept with the last content)
   target 'panel'    = panel settings (saved once for the device)
------------------------------------------------------------------- */

const SETTINGS_PAGE = document.documentElement.dataset.page === 'settings';
const VARY_ON = values => Number(values.varyColors) === 1;

const SECTIONS = [
  // in the Display module of the apps view
  { title: 'Display', place: 'display', items: [
    { key: 'panelBrightness', target: 'panel', label: 'Main brightness', type: 'range', min: 0, max: 100, unit: '%',
      title: 'Hardware dimming: the LEDs are lit for a shorter time, every color step stays, no dither. Tip for a visible dither: main brightness 100 and a low depth.' },
    { key: 'bitDepth', target: 'panel', label: 'Bit depth (reboot)', type: 'range', min: 1, max: 6,
      title: 'Lower = fewer WiFi artifacts, fewer brightness steps (the dither fills in between)' },
    { key: 'blackFloor', target: 'panel', label: 'Black floor', type: 'checkbox',
      title: 'On: a color above 0 is never black, at least the dimmest LED step (solid, no dither below it). Keeps dark colors visible with a gamma curve, mostly useful with Dithering off.' },
    { key: 'varyColors', target: 'panel', label: 'vary colors', type: 'checkbox',
      title: 'Hue, saturation and brightness stray a little from pixel to pixel. Only on the panels: the saved drawing keeps its colors. For the whole device.' },
    { key: 'varyHue', target: 'panel', label: 'Vary hue', type: 'range', min: 0, max: 180, showWhen: VARY_ON, format: v => '\u00b1' + v + '\u00b0',
      title: 'How far the hue of a pixel may move.' },
    { key: 'varySaturation', target: 'panel', label: 'Vary saturation', type: 'range', min: 0, max: 100, showWhen: VARY_ON, format: v => '\u00b1' + v + '%',
      title: 'Share of the color\'s own saturation. White and grays stay gray.' },
    { key: 'varyBrightness', target: 'panel', label: 'Vary brightness', type: 'range', min: 0, max: 100, showWhen: VARY_ON, format: v => '\u00b1' + v + '%',
      title: 'Share of the color\'s own brightness. Black stays black.' },
    { type: 'note', className: 'reboot-needed' },
  ]},
  // same order and names as the Dithering section of Noise Fields
  { title: 'Dithering', enable: { key: 'ditherEnabled', target: 'panel',
      title: 'Enable dithering. Off: plain color, every channel truncated to the panel step below, no dither at all (and no grayscale).' },
    items: [
    { key: 'ditherMode', target: 'panel', label: 'Mode', type: 'select',
      options: [[0, 'Color'], [1, 'Grayscale']],
      title: 'Color: every channel is dithered on its own. Grayscale: every pixel is turned into its gray and dithered once, with the grayscale palette below; the colors only count by their brightness.' },
    // the numbers are the ones saved on the device, the list is sorted by type
    { key: 'ditherPattern', target: 'panel', label: 'Pattern', type: 'select',
      options: [[0, 'Bayer 4x4'], [1, 'Bayer 8x8'],
                [4, 'Halftone 4x4'], [2, 'Halftone 8x8'],
                [5, 'Blue Noise 4x4'], [6, 'Blue Noise 8x8'], [3, 'Blue Noise 16x16']],
      title: 'Bayer = fine crosshatch, Halftone = growing dots like print, Blue Noise = no visible pattern. 4x4 gives 16 in-between steps, 8x8 and 16x16 give 64.' },
    { key: 'ditherAmount', target: 'panel', label: 'Amount', type: 'range', min: 0, max: 100, unit: '%',
      title: '100% = full dither, every brightness is shown exactly on average. 0% = no dither: each color is rounded to the nearest step the panel can show.' },
    { key: 'ditherRefreshFrames', target: 'panel', label: 'Refresh (frames)', type: 'range', min: 1, max: 60,
      format: v => tr(v === 1 ? 'every {0} frame' : 'every {0} frames', v),
      title: 'How many frames (1 frame = 33 ms) the dither pattern stays put before it moves. Moving hides the pattern but makes dim colors shimmer.' },
    { key: 'ditherRefreshEnabled', target: 'panel', label: 'Refresh dither pattern', type: 'checkbox',
      title: 'Unchecked: the pattern never moves, a fixed still texture whatever the refresh above says.' },
    { key: 'grayscalePalette', target: 'panel', label: 'Grayscale palette', type: 'select',
      options: [[0, 'Neutral'], [1, 'Legacy']], showWhen: values => Number(values.ditherMode) === 1,
      title: 'Neutral: red, green and blue always get the same power, every level is a true gray at any bit depth. Legacy: the 190 level ladder of Noise Fields, the channels may differ by a step - more levels, but the dark end is tinted green / blue / cyan (below bit depth 6 the tint gets coarser).' },
    { type: 'button', label: 'Save settings', action: () => savePanelSettings() },
    { type: 'note', className: 'panel-save-note' },
  ]},
  { title: 'Image', items: [
    { key: 'skipPixels', target: 'panel', label: 'Skip pixels', type: 'range', min: 1, max: 16,
      format: v => v === 1 ? tr('off') : tr('every {0}{1} drawn', v, v === 2 ? 'nd' : v === 3 ? 'rd' : 'th'),
      title: 'Only every n-th LED is drawn, the others stay black, spread evenly over the panels (2 = a checkerboard, half the LEDs; 4 = one LED in four). 1 = off, every LED drawn. Saves power. For the whole device.' },
    { key: 'vignette', target: 'panel', label: 'Vignette', type: 'range', min: 0, max: 100,
      format: v => v ? v + '%' : tr('off'),
      title: 'Darker towards the edges of the picture (all panels together), for drawings: how much darker the middle of the edges gets (the corners as much). The dither makes the in-between brightness. For the whole device.' },
    { key: 'panelDitherBits', target: 'panel', label: 'Depth', type: 'range', min: 1, max: 6,
      format: v => v === 6 ? tr('off') : tr(v === 1 ? '{0} bit ({1} levels)' : '{0} bits ({1} levels)', v, 2 ** v),
      title: 'How many levels of the full LED power each color is made from (1 bit = off or fully on). 6 = off.' },
    { key: 'gammaMode', target: 'panel', label: 'Gamma', type: 'select',
      options: [[0, 'Off (linear)'], [1, 'CIE 1931'], [2, 'Power'], [3, 'Adafruit (2.8)']],
      title: 'Off: a color value is LED power (50% gray = half the power, looks bright to the eye). CIE 1931 / Power: values go through a curve first, so fades and dark colors look even; the dither fills the many in-between steps the dark end then needs (with Dithering off, dark colors collapse to black).' },
    { key: 'gamma10', target: 'panel', label: 'Gamma value', type: 'range', min: 10, max: 40,
      format: v => (v / 10).toFixed(1), showWhen: values => Number(values.gammaMode) === 2,
      title: 'Exponent of the power curve: 1.0 = linear, 2.2 = like a screen, higher = darker mid tones.' },
    { type: 'button', label: 'Save settings', action: () => savePanelSettings() },
    { type: 'note', className: 'panel-save-note' },
  ]},
  // the board's accelerometer (motion.ino): the pen of the Pixels tab, moved by tilting
  { title: 'Motion sensor', enable: { key: 'motionEnabled', target: 'panel',
      title: 'Read the motion sensor of the board (an accelerometer: it feels tilt and shaking, it is no gyro). On: tilting the board moves a pen over the drawing.' },
    items: [
    { type: 'note', id: 'motionReadout', className: 'motion-readout' },
    // Pixels: the motion pen instead of the mouse (pixel_editor.js)
    { type: 'pen' },
    { key: 'motionMouseMode', target: 'panel', label: 'Pen', type: 'select',
      options: [[0, 'Tilt moves it (rolls)'], [1, 'Tilt points (angle = place)']],       title: 'Tilt moves it: the pen rolls downhill like a ball and stays where it is when you hold the board level. Tilt points: the angle is the place, level = the middle.' },
    { key: 'motionSensitivity', target: 'panel', label: 'Sensitivity', type: 'range', min: 1, max: 100,
            title: 'How far / fast the pen goes for a tilt. Tilt moves it: at 50, 30 degrees of tilt = about 75 pixels a second. Tilt points: at 50 about 24 degrees reach the edge.' },
    { type: 'button', label: 'Level here (the pen rests in this position)', action: () => post('/motion/level') },
    { key: 'motionSwapXY', target: 'panel', label: 'Swap x and y', type: 'checkbox',
      title: 'How the board sits behind the panels. Lay the panels flat, face up: acceleration z should be about 9.8; tilt the right edge down: acceleration x should go below 0; the lower edge down: acceleration y below 0. If not, swap / flip until it is.' },
    { key: 'motionFlipX', target: 'panel', label: 'Flip x', type: 'checkbox',
      title: 'x the other way round (see Swap x and y).' },
    { key: 'motionFlipY', target: 'panel', label: 'Flip y', type: 'checkbox',
      title: 'y the other way round (see Swap x and y).' },
    { type: 'button', label: 'Save settings', action: () => savePanelSettings() },
    { type: 'note', className: 'panel-save-note' },
  ]},
  // rarely touched
  { title: 'Panel settings', place: 'setup', items: [
    { key: 'panelCount', target: 'panel', label: 'Panel count (reboot)', type: 'range', min: 1, max: 10,
      format: v => v + ' (64 x ' + (32 * v) + ')',
      title: 'How many 64 x 32 panels are chained, stacked into one tall picture. Applies after a reboot.' },
    { key: 'panelLayout', target: 'panel', label: 'Panel layout (reboot)', type: 'select',
      options: [[-2, 'Serpentine'], [2, 'Progressive']],
      title: 'How the cable runs through the panels: Serpentine = every second panel is upside down (short cables), Progressive = all panels the same way up. Applies after a reboot.' },
    { key: 'doubleBuffer', target: 'panel', label: 'Double buffer (reboot)', type: 'checkbox',
      title: 'On: every picture is drawn in the background and swapped in whole, no tearing. Off: drawn straight onto the panel (flicker and tearing possible), but half the RAM, which allows more panels or a higher bit depth.' },
    { key: 'showLastContent', target: 'panel', label: 'Show last content on startup', type: 'checkbox',
      title: 'On: after the boot animation (name, IP) the board shows the drawing it showed last, without opening the page. Off: the board waits until a page shows a drawing. For the whole device.' },
    { type: 'button', label: 'Save settings', action: () => savePanelSettings() },
    { type: 'note', className: 'panel-save-note' },
    { type: 'note', id: 'rebootNote' },
  ]},
];

let settings = {};
let panel = {};
let lastEditAt = 0;
const pending = { settings: {}, panel: {} };
let flushTimer = null;
const controlElements = {};   // key -> { input, valueLabel, def }

/* ---------------- talking to the device ---------------- */

// A request that fails (no answer, an error page, a login) shows a note on top of the page and
// throws, so nobody goes on as if it had worked. A reply with "ok: false" is a normal answer.
const REQUEST_TIMEOUT_MS = 20000;

function showConnectionProblem(text) {
  const note = document.getElementById('connNote');
  if (!note) return;
  note.textContent = text;
  note.hidden = false;
}

function hideConnectionProblem() {
  const note = document.getElementById('connNote');
  if (note && !note.hidden) note.hidden = true;
}

async function request(path, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(path, Object.assign({ signal: controller.signal }, options));
  } catch (e) {
    showConnectionProblem(tr(e.name === 'AbortError'
      ? 'The board does not answer. Your changes stay in this page and are sent again.'
      : 'No connection to the board. Your changes stay in this page and are sent again.'));
    throw e;
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try { data = await response.json(); } catch (e) { /* not JSON: an error page */ }
  if (data === null) {
    showConnectionProblem(response.status === 401
      ? tr('Login needed: reload the page and sign in.')
      : tr('The board answered with an error ({0}). Try again in a moment.', response.status));
    throw new Error('HTTP ' + response.status);
  }
  hideConnectionProblem();
  return data;
}

function post(path, body) {
  return request(path, { method: 'POST', body: JSON.stringify(body || {}) });
}

function get(path) {
  return request(path);
}

// anything that fails without its own handling (a button, a poll) at least shows the note
window.addEventListener('unhandledrejection', event => {
  const note = document.getElementById('connNote');
  if (note && note.hidden) showConnectionProblem(tr('Something did not work: {0}', (event.reason && event.reason.message) || event.reason));
});

function queueChange(target, key, value) {
  pending[target][key] = value;
  if (target === 'panel') {
    panel[key] = value;
  }
  lastEditAt = Date.now();
  clearTimeout(flushTimer);
  flushTimer = setTimeout(flushChanges, 120);
}

// Sends the edits made so far. A send that fails puts its edits back (newer edits of the same
// value win) and tries again in a few seconds; false then. True when everything arrived.
// One after the other: a call while edits are still on their way waits for them first.
let flushChain = Promise.resolve();
function flushChanges() {
  flushChain = flushChain.then(sendChanges, sendChanges);
  return flushChain;
}

async function sendChanges() {
  const changes = { settings: pending.settings, panel: pending.panel };
  pending.settings = {};
  pending.panel = {};
  let allSent = true;
  for (const target of ['settings', 'panel']) {
    if (!Object.keys(changes[target]).length) continue;
    try {
      const reply = await post(target === 'settings' ? '/set' : '/panel', changes[target]);
      if (target === 'panel') {
        setPanelSaveNote(UNSAVED_TEXT);
        if (reply.needsReboot) showRebootNote();
      }
    } catch (e) {
      pending[target] = Object.assign({}, changes[target], pending[target]);
      allSent = false;
    }
  }
  if (!allSent) {
    clearTimeout(flushTimer);
    flushTimer = setTimeout(flushChanges, 3000);
    return false;
  }
  return true;
}

async function savePanelSettings() {
  if (!await flushChanges()) { setPanelSaveNote(tr('Not saved: the board did not get the changes yet.')); return; }
  setPanelSaveNote(await saveOnBoard() || tr('Settings saved.'));
}

// The board writes all settings to flash. '' when that worked, else what went wrong.
async function saveOnBoard() {
  try {
    const reply = await post('/panel/save');
    return reply.ok ? '' : tr('Not saved: {0}', tr(reply.error || ''));
  } catch (e) { return tr('The board did not answer.'); }
}

const UNSAVED_TEXT = tr('Settings changed - not saved yet (press Save settings).');

// the same note sits under every Save settings button
function setPanelSaveNote(text) {
  for (const note of document.querySelectorAll('.panel-save-note')) note.textContent = text;
}

function showRebootNote() {
  // Panel settings (settings page) and Display (bit depth, apps view)
  for (const note of document.querySelectorAll('#rebootNote, .reboot-needed')) {
    note.innerHTML = tr('Reboot needed to apply panel count / layout / bit depth.') + ' ' +
      '<button type="button" class="btn-sm" onclick="rebootDevice()">' + tr('Reboot now (saves settings)') + '</button>';
  }
}

const REBOOTING_TEXT = tr('Rebooting... reload this page in a few seconds.');

async function rebootDevice() {
  await post('/reboot');
  for (const note of document.querySelectorAll('#rebootNote, .reboot-needed')) note.textContent = REBOOTING_TEXT;
}

// the Save settings button at the end of the page: edits not sent yet first, then the
// board writes its settings to flash right away
async function saveSettingsFromButton() {
  const note = document.getElementById('rebootButtonNote');
  if (!await flushChanges()) { note.textContent = tr('Not saved: the board did not get the changes yet.'); return; }
  const problem = await saveOnBoard();
  if (problem) { note.textContent = problem; return; }
  setPanelSaveNote('');
  note.textContent = tr('Settings saved.');
  setTimeout(() => { if (note.textContent === tr('Settings saved.')) note.textContent = ''; }, 3000);
}

// the Reboot button at the end of the page
async function rebootFromButton() {
  if (!confirm(tr('Reboot the board? Unsaved settings are saved first.'))) return;
  if (!await flushChanges()) return;   // the note on top says why
  await post('/reboot');
  document.getElementById('rebootButtonNote').textContent = REBOOTING_TEXT;
}

/* ---------------- building the controls ---------------- */

function element(tag, className, html) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (html !== undefined) el.innerHTML = html;
  return el;
}

function buildControls() {
  for (const section of SECTIONS) {
    if (section.place === 'display') {   // its module is in index.html, only the rows are built
      const module = document.querySelector(".control-group[data-collapse='Display']");
      for (const def of section.items) module.appendChild(buildControl(def));
      continue;
    }
    const container = document.getElementById(section.place === 'setup' ? 'setupControls' : 'controls');
    const group = element('div', 'control-group');
    group.dataset.collapse = section.title;   // the English name: the key of the collapsed state and the module order
    const heading = element('h2');
    if (section.enable) heading.appendChild(buildSectionEnable(section.enable));
    heading.appendChild(document.createTextNode(tr(section.title)));
    group.appendChild(heading);
    for (const def of section.items) group.appendChild(buildControl(def));
    container.appendChild(group);
  }
  updateControlVisibility();
}

const COLLAPSE_STORAGE_PREFIX = 'brightByteCollapsed:';

// Collapsed when a browser opens the page the first time (the setup of bright1814
// on 2026-11-18); a module opened or closed once keeps that in this browser.
const COLLAPSED_BY_DEFAULT = new Set(['Panel settings', 'Schedule', 'Motion sensor']);

// a module renamed since keeps the collapsed state saved under its old name
const COLLAPSE_OLD_NAMES = { Image: 'Brightness' };

function loadCollapsed(key) {
  let saved = null;
  try {
    saved = localStorage.getItem(COLLAPSE_STORAGE_PREFIX + key);
    if (saved === null && COLLAPSE_OLD_NAMES[key]) saved = localStorage.getItem(COLLAPSE_STORAGE_PREFIX + COLLAPSE_OLD_NAMES[key]);
  } catch (e) { /* private window */ }
  return saved === null ? COLLAPSED_BY_DEFAULT.has(key) : saved === '1';
}

function saveCollapsed(key, collapsed) {
  try { localStorage.setItem(COLLAPSE_STORAGE_PREFIX + key, collapsed ? '1' : '0'); }
  catch (e) {}
}

// click on a section's h2 collapses it, except clicks on controls living in the heading
// (the Dithering / Schedule on-off checkbox) which must keep their own behavior
function makeCollapsible(group, heading) {
  const key = group.dataset.collapse || heading.textContent.trim();   // Code: not the file name
  heading.classList.add('collapsible-header');
  heading.insertBefore(element('span', 'collapse-indicator'), heading.firstChild);
  if (loadCollapsed(key)) group.classList.add('collapsed');
  heading.addEventListener('click', e => {
    if (e.target.closest('input, button, select, a, label')) return;
    if (group.dataset.justDragged) { delete group.dataset.justDragged; return; }   // the end of a drag, not a click
    const collapsed = group.classList.toggle('collapsed');
    saveCollapsed(key, collapsed);
  });
}

// every module (Pixels, Playback, Image, Dithering, Panels, Schedule, Motion) collapses
function initCollapsibleSections() {
  for (const group of document.querySelectorAll('.control-group')) {
    const heading = group.querySelector(':scope > h2');
    if (heading) makeCollapsible(group, heading);
  }
}

// the on/off checkbox in a section's heading, like the one of the schedule
function buildSectionEnable(def) {
  const label = element('label', 'section-enable');
  if (def.title) label.title = tr(def.title);
  const input = element('input');
  input.type = 'checkbox';
  input.id = def.key;
  input.onchange = () => { queueChange(def.target || 'settings', def.key, input.checked ? 1 : 0); updateControlVisibility(); };
  label.appendChild(input);
  controlElements[def.key] = { input, valueLabel: null, def: Object.assign({ type: 'checkbox' }, def) };
  return label;
}

// rows with showWhen are only shown when it is true for the current values
function currentValues() {
  const values = Object.assign({}, settings, panel);
  for (const key in controlElements) {
    const { input, def } = controlElements[key];
    values[key] = def.type === 'checkbox' ? (input.checked ? 1 : 0) : input.value;
  }
  return values;
}

function updateControlVisibility() {
  const values = currentValues();
  for (const key in controlElements) {
    const { row, def } = controlElements[key];
    if (row && def.showWhen) row.hidden = !def.showWhen(values);
  }
}

// the Pixels tab is shown (pixel_editor.js sets body data-app)
function inPixels() { return document.body.dataset.app === 'pixels'; }

function buildControl(def) {
  if (def.type === 'pen') {   // Pixels only (pixels.css): DOWN draws, and where the pen is
    const box = element('div', 'motion-pen');
    box.innerHTML = "<label class='checkbox-label'><input type='checkbox' id='motionPenDraws' checked> <span></span></label><p class='reboot-note' id='pxPenNote'></p>";
    box.querySelector('label').title = tr('Tilting moves a pen over the drawing; while DOWN on the board is held it draws with the tool, like the mouse. UP on the board switches Motion (the pen) on / off.');
    box.querySelector('label span').textContent = tr('DOWN button draws (pen)');
    return box;
  }
  if (def.type === 'note') {
    const note = element('p', 'reboot-note' + (def.className ? ' ' + def.className : ''));
    if (def.id) note.id = def.id;
    return note;
  }
  if (def.type === 'button') {
    const button = element('button', 'btn-io btn-block');
    button.textContent = tr(def.label);
    button.type = 'button';
    button.onclick = def.action;
    return button;
  }

  if (def.type === 'checkbox') {
    const box = element('div', 'checkbox-container');
    const label = element('label', 'checkbox-label');
    if (def.title) label.title = tr(def.title);
    const input = element('input');
    input.type = 'checkbox';
    input.id = def.key;
    input.onchange = () => { queueChange(def.target || 'settings', def.key, input.checked ? 1 : 0); updateControlVisibility(); };
    label.appendChild(input);
    label.appendChild(document.createTextNode(tr(def.label)));
    box.appendChild(label);
    controlElements[def.key] = { input, valueLabel: null, def, row: box };
    return box;
  }

  const row = element('div', def.type === 'range' ? 'slider-container' : 'dropdown-container');
  const label = element('span', 'slider-label');
  label.textContent = tr(def.label);
  if (def.title) label.title = tr(def.title);
  row.appendChild(label);

  let input;
  let valueLabel = null;
  if (def.type === 'range') {
    input = element('input');
    input.type = 'range';
    input.min = def.min;
    input.max = def.max;
    valueLabel = element('span', 'slider-value');
    input.oninput = () => {
      valueLabel.textContent = formatValue(def, Number(input.value));
      queueChange(def.target || 'settings', def.key, Number(input.value));
    };
  } else {
    input = element('select');
    for (const [value, text] of def.options) input.add(new Option(tr(text), value));
    input.onchange = () => {
      queueChange(def.target || 'settings', def.key, Number(input.value));
      updateControlVisibility();
    };
  }
  input.id = def.key;
  row.appendChild(input);
  if (valueLabel) row.appendChild(valueLabel);
  controlElements[def.key] = { input, valueLabel, def, row };
  return row;
}

function formatValue(def, value) {
  if (def.format) return def.format(value);
  return value + (def.unit || '');
}

/* ---------------- settings (wheel): theme and the device ---------------- */
// Theme: dark, bright, auto (follows the system) or one of the colorful
// themes in themes.css; remembered in this browser.
const PARTNER_THEMES = ['candy', 'sorbet', 'paper', 'ocean', 'sunset', 'phosphor', 'forest', 'earth', 'sand', 'ice', 'cyber', 'circuit', 'plasma', 'chrome'];
let themePref = 'ice';
try { themePref = localStorage.getItem('brightByteTheme') || 'ice'; } catch (e) { /* private window */ }
const systemIsLight = matchMedia('(prefers-color-scheme: light)');

function applyTheme() {
  if (PARTNER_THEMES.includes(themePref)) { document.documentElement.dataset.theme = themePref; return; }
  const light = themePref === 'light' || (themePref === 'auto' && systemIsLight.matches);
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
}

function setTheme(pref) {
  themePref = pref;
  try { localStorage.setItem('brightByteTheme', pref); } catch (e) { /* private window */ }
  applyTheme();
  applyThemeLook();
}

/* Brightness, contrast and saturation of the theme (Settings > Theme). Every
   color token of the theme is read as the theme defines it and written back
   changed, inline on <html>. Saved on the board (device.json), 5 s after the
   last slider move. */
const THEME_LOOK_KEYS = ['uiBrightness', 'uiContrast', 'uiSaturation'];
let themeLook = { uiBrightness: 100, uiContrast: 100, uiSaturation: 100 };
let themeLookSaveTimer = null;
let themeColorTokens = null;   // names of the --tokens that hold a color

function findThemeColorTokens() {
  const names = new Set();
  for (const sheet of document.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch (e) { continue; }
    for (const rule of rules) {
      if (!rule.style || !/^:root/.test(rule.selectorText || '')) continue;
      for (const name of rule.style) {
        if (name.startsWith('--') && /^\s*#[0-9a-f]{3,8}\s*$/i.test(rule.style.getPropertyValue(name))) names.add(name);
      }
    }
  }
  return [...names];
}

function parseHexColor(text) {
  let hex = text.trim().slice(1);
  if (hex.length === 3 || hex.length === 4) hex = [...hex].map(c => c + c).join('');
  const n = parseInt(hex.slice(0, 6), 16);
  return { rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255], alpha: hex.length === 8 ? hex.slice(6) : '' };
}

function changeColor(rgb) {
  const b = themeLook.uiBrightness / 100, k = themeLook.uiContrast / 100, s = themeLook.uiSaturation / 100;
  let c = rgb.map(v => v / 255);
  const luma = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  c = c.map(v => luma + (v - luma) * s);              // saturation
  c = c.map(v => (v - 0.5) * k + 0.5);                 // contrast around the middle
  c = c.map(v => v * b);                               // brightness
  return c.map(v => Math.round(Math.min(1, Math.max(0, v)) * 255));
}

function applyThemeLook() {
  const root = document.documentElement;
  if (!themeColorTokens) themeColorTokens = findThemeColorTokens();
  for (const name of themeColorTokens) root.style.removeProperty(name);
  const neutral = THEME_LOOK_KEYS.every(key => Number(themeLook[key]) === 100);
  if (neutral) return;
  const computed = getComputedStyle(root);
  for (const name of themeColorTokens) {
    const value = computed.getPropertyValue(name);
    if (!/^\s*#/.test(value)) continue;
    const { rgb, alpha } = parseHexColor(value);
    const changed = changeColor(rgb);
    root.style.setProperty(name, '#' + changed.map(v => v.toString(16).padStart(2, '0')).join('') + alpha);
  }
}

function setThemeLook(key, value) {
  themeLook[key] = Number(value);
  showThemeLook();
  applyThemeLook();
  clearTimeout(themeLookSaveTimer);
  themeLookSaveTimer = setTimeout(() => {
    post('/device/ui', themeLook).catch(() => {});
  }, 5000);
}

function showThemeLook() {
  for (const key of THEME_LOOK_KEYS) {
    const input = document.getElementById(key);
    if (input && document.activeElement !== input) input.value = themeLook[key];
    const label = document.getElementById(key + 'Value');
    if (label) label.textContent = themeLook[key] + '%';
  }
}

function resetThemeLook() {
  for (const key of THEME_LOOK_KEYS) setThemeLook(key, 100);
}

systemIsLight.addEventListener('change', () => { applyTheme(); applyThemeLook(); });
applyTheme();

let deviceInfo = { name: 'matrix', hostname: 'matrix', hotspotEnabled: 1, user: '', hasPassword: false, wifi: [], wifiConnected: '' };

async function loadDeviceInfo() {
  try { deviceInfo = await get('/device'); } catch (e) { return; }
  // the look of the page, saved on the board (missing on older firmware: 100 = unchanged)
  for (const key of THEME_LOOK_KEYS) {
    const value = Number(deviceInfo[key]);
    themeLook[key] = Number.isFinite(value) && deviceInfo[key] !== undefined ? value : 100;
  }
  showThemeLook();
  applyThemeLook();
  showDeviceName();
  renderWifi();
  fillDeviceForm();
}

function showDeviceName() {
  document.title = deviceInfo.name;
}

function hostnameOf(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'matrix';
}

// the board's own WiFi and default page login: matrix + the id (defaultPassword() in device_settings.ino)
function defaultLoginPassword() { return 'matrix' + (deviceInfo.boardId || ''); }

function openSettings() {
  document.getElementById('themeSelect').value = themePref;
  openModal('settingsModal');
  refreshWifi();
}

// The WiFi list and the form to add one, in every .wifi-box (settings page and the wheel).
function buildWifiBoxes() {
  for (const box of document.querySelectorAll('.wifi-box')) {
    const field = (text, type, maxLength) => {
      const label = element('label');
      const input = element('input');
      input.type = type;
      input.maxLength = maxLength;
      input.spellcheck = false;
      input.autocapitalize = 'off';
      input.autocomplete = type === 'password' ? 'new-password' : 'off';
      label.append(tr(text), input);
      return { label, input };
    };
    const ssid = field('Network name', 'text', 32);
    const password = field('Password', 'password', 63);
    const error = element('p', 'form-error');
    const add = element('button', 'btn-accent btn-block');
    add.type = 'button';
    add.textContent = tr('Add network');
    add.onclick = () => addWifi(box, ssid.input, password.input, error);
    const note = element('p', 'settings-note');
    note.textContent = tr('The board joins the first of these it finds. The password is sent unencrypted (http) and can not be read back.');
    box.append(element('p', 'settings-note wifi-now'), element('div', 'wifi-list'), ssid.label, password.label, error, add, note);
  }
}

function renderWifi() {
  for (const box of document.querySelectorAll('.wifi-box')) {
    const list = box.querySelector('.wifi-list');
    if (!list) continue;
    box.querySelector('.wifi-now').textContent = deviceInfo.wifiConnected
      ? tr('Connected to {0}', deviceInfo.wifiConnected)
      : tr(deviceInfo.wifiPrivate ? 'Connected to a private network (name not shown, not in the list below)' : 'Not connected to a WiFi');
    list.textContent = '';
    if ((deviceInfo.wifi || []).length) {
      const heading = element('p', 'settings-note');
      heading.textContent = tr('Saved networks:');
      list.appendChild(heading);
    }
    // forgetting only on the settings page, not in the dialog of the wheel
    const canForget = !box.closest('.modal');
    for (const network of deviceInfo.wifi || []) list.appendChild(wifiRow(box, network, canForget));
  }
}

function wifiButton(text, onclick) {
  const button = element('button', 'btn-io btn-sm');
  button.type = 'button';
  button.textContent = tr(text);
  button.onclick = onclick;
  return button;
}

function wifiRow(box, network, canForget) {
  const row = element('div', 'wifi-row');
  const name = element('span');
  name.textContent = network.ssid;
  row.append(name, wifiButton('Edit', () => editWifi(box, row, network)));
  if (canForget) row.append(wifiButton('Forget', () => forgetWifi(box, network.ssid)));
  const label = element('label', 'wifi-show');
  const show = element('input');
  show.type = 'checkbox';
  show.checked = network.show !== false;
  show.onchange = async () => {
    try { await post('/wifi/show', { ssid: network.ssid, show: show.checked }); network.show = show.checked; }
    catch (e) { show.checked = !show.checked; }
  };
  label.append(tr('Show name and IP at start'), show);
  row.append(label);
  return row;
}

// The row becomes a form: a new name and a new password.
// The saved password is never sent to the page, so there is nothing to show.
function editWifi(box, row, network) {
  const name = element('input');
  name.type = 'text';
  name.maxLength = 32;
  name.value = network.ssid;
  name.setAttribute('aria-label', tr('Network name'));
  const password = element('input');
  password.type = 'password';
  password.maxLength = 63;
  password.autocomplete = 'new-password';
  password.placeholder = tr('new password (empty: unchanged)');
  password.setAttribute('aria-label', tr('Password'));
  const error = box.querySelector('.form-error');
  row.className = 'wifi-row wifi-edit';
  row.textContent = '';
  row.append(name, password,
    wifiButton('Save', () => addWifi(box, name, password, error, network.ssid)),
    wifiButton('Cancel', renderWifi));
}

// only the WiFi part: what is typed in the Board module stays
async function refreshWifi() {
  let info;
  try { info = await get('/device'); } catch (e) { return; }
  deviceInfo.wifi = info.wifi;
  deviceInfo.wifiConnected = info.wifiConnected;
  deviceInfo.wifiPrivate = info.wifiPrivate;
  renderWifi();
}

async function addWifi(box, ssidInput, passwordInput, error, old) {
  const ssid = ssidInput.value.trim();
  const password = passwordInput.value;
  error.textContent = '';
  if (!ssid) { error.textContent = tr('Enter the name of the network.'); return; }
  if (password && (password.length < 8 || password.length > 63)) { error.textContent = tr('The WiFi password needs 8 to 63 characters.'); return; }
  const body = { ssid };
  if (old && old !== ssid) {   // a new name takes the password as typed (empty: an open network)
    body.old = old;
    body.password = password;
  } else if (password || !(deviceInfo.wifi || []).some(n => n.ssid === ssid)) {
    body.password = password;   // empty: a known network keeps its password, a new one is open
  }
  let reply;
  try { reply = await post('/wifi/add', body); } catch (e) { error.textContent = tr('The board did not answer.'); return; }
  if (!reply.ok) { error.textContent = reply.error ? tr(reply.error) : tr('Not saved.'); return; }
  if (!old) ssidInput.value = passwordInput.value = '';
  if (reply.restarting) {
    box.textContent = tr('Saved. The board restarts and joins the network. Connect this device to the same WiFi, then open {0}', deviceInfo.hostname + '.local');
    return;
  }
  error.textContent = tr('Saved.');
  refreshWifi();
}

async function forgetWifi(box, ssid) {
  if (!confirm(tr('Forget the network {0}?', ssid))) return;
  try { await post('/wifi/forget', { ssid }); } catch (e) { box.querySelector('.form-error').textContent = tr('The board did not answer.'); return; }
  refreshWifi();
}

// applies after the next restart
async function setHotspot(box) {
  if (!box.checked && !confirm(tr('Switch off the board\'s own WiFi? Without a known network it can then only be reached over USB.'))) { box.checked = true; return; }
  try {
    const reply = await post('/device/save', { hotspotEnabled: box.checked ? 1 : 0 });
    deviceInfo.hotspotEnabled = box.checked ? 1 : 0;
    if (reply.restarting) deviceStatus(tr('Restarting...'));
  } catch (e) { box.checked = !box.checked; }
}

function deviceStatus(text) {
  for (const status of document.querySelectorAll('.device-status')) status.textContent = text;
}

function fillDeviceForm() {
  document.getElementById('deviceName').value = deviceInfo.name;
  document.getElementById('deviceHotspot').checked = !!deviceInfo.hotspotEnabled;
  document.getElementById('deviceWebLogin').checked = !!deviceInfo.webLogin;
  document.getElementById('deviceWebLoginNote').textContent = tr('On: the page asks for user {0} and password {1} (the same as its own WiFi).',
    deviceInfo.boardId || 'id', defaultLoginPassword());
  const bootFont = document.getElementById('deviceBootFont');
  bootFont.value = deviceInfo.bootFont || 'default';
  if (!bootFont.value) bootFont.value = 'default';   // a font this page does not list
  // no own login: the default one is shown (board id / matrix + id), saved unchanged it stays the default
  const ownLogin = deviceInfo.hasPassword;
  document.getElementById('deviceUser').value = ownLogin ? deviceInfo.user : (deviceInfo.boardId || '');
  const password = document.getElementById('devicePassword');
  password.type = ownLogin ? 'password' : 'text';
  password.value = ownLogin ? '' : defaultLoginPassword();
  password.placeholder = ownLogin ? tr('unchanged') : '';
  deviceStatus('');
  updateDeviceHost();
}

function updateDeviceHost() {
  const name = document.getElementById('deviceName').value.trim();
  document.getElementById('deviceHost').textContent = tr('Also the network name of the board: {0}', hostnameOf(name) + '.local');
}

async function saveDeviceSettingsFromForm() {
  const name = document.getElementById('deviceName').value.trim();
  let user = document.getElementById('deviceUser').value.trim();
  let password = document.getElementById('devicePassword').value;
  // the default login (board id / matrix + id, or empty) = no own login
  if (!deviceInfo.hasPassword && (user === '' || (user === deviceInfo.boardId && (password === defaultLoginPassword() || password === '')))) {
    user = ''; password = '';
  }
  if (!name) { deviceStatus(tr('The name can not be empty.')); return; }
  if (user && !password && !deviceInfo.hasPassword) { deviceStatus(tr('Enter a password for the user.')); return; }
  if (password && password.length < 4) { deviceStatus(tr('The password needs at least 4 characters.')); return; }
  const body = { name,
    webLogin: document.getElementById('deviceWebLogin').checked ? 1 : 0,
    bootFont: document.getElementById('deviceBootFont').value, user };
  if (user && password) body.password = password;
  const restartNeeded = name !== deviceInfo.name ||
    body.webLogin !== deviceInfo.webLogin || user !== (deviceInfo.user || '') || !!body.password;
  if (restartNeeded && !confirm(tr('Save and restart the board now? Saved drawings stay as they are.'))) return;
  await flushChanges();
  let reply;
  try { reply = await post('/device/save', body); } catch (e) { deviceStatus(tr('The board did not answer.')); return; }
  if (!reply.ok) { deviceStatus(reply.error ? tr(reply.error) : tr('Not saved.')); return; }
  if (reply.restarting === false) { deviceStatus(tr('Saved.')); deviceInfo.bootFont = body.bootFont; return; }
  const target = 'http://' + reply.hostname + '.local/';
  const message = '<b>' + tr('Restarting...') + '</b> ' + (reply.hostname !== deviceInfo.hostname
      ? tr('The board is back in a few seconds at {0}', '<a href="' + target + '">' + target + '</a>')
      : tr('The board is back in a few seconds, reload this page')) +
    (user ? ' ' + tr('(log in with the new password)') : '') + '.';
  for (const status of document.querySelectorAll('.device-status')) status.innerHTML = message;
  if (reply.hostname !== deviceInfo.hostname) setTimeout(() => { location.href = target; }, 9000);
}

document.addEventListener('input', event => {
  if (event.target.id === 'deviceName') updateDeviceHost();
  // only the default password is shown in plain text, a typed one is hidden
  if (event.target.id === 'devicePassword' && event.target.value !== defaultLoginPassword()) event.target.type = 'password';
});
// a boot font choice shows the boot screen with it on the panels for 3 s (saved only with Save)
document.addEventListener('change', event => {
  if (event.target.id === 'deviceBootFont') post('/device/bootpreview', { bootFont: event.target.value }).catch(() => {});
});

/* ---------------- schedule (see schedule.ino) ---------------- */
// Up to 8 on/off periods, each { days: bit mask (bit 0 = Sunday), on: 'HH:MM', off: 'HH:MM' }.
// Every change goes to the device right away, it saves the schedule by itself.

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ALL_DAYS = 0x7F;
const MAX_PERIODS = 8;
let schedulePeriods = [{ days: ALL_DAYS, on: '08:00', off: '22:00' }];

async function sendSchedule(changes) {
  lastEditAt = Date.now();   // the next poll must not undo this
  await post('/schedule', changes);
}

function commitPeriods(rerender) {
  if (rerender) renderSchedulePeriods();
  sendSchedule({ periods: schedulePeriods });
}

function addSchedulePeriod() {
  if (schedulePeriods.length >= MAX_PERIODS) return;
  schedulePeriods.push({ days: ALL_DAYS, on: '08:00', off: '22:00' });
  commitPeriods(true);
}

function buildPeriodRow(period, index) {
  const row = element('div', 'schedule-window');
  const head = element('div', 'schedule-window-head');
  head.appendChild(element('span', 'slider-label', schedulePeriods.length > 1 ? tr('Period {0}', index + 1) : tr('Period')));
  if (schedulePeriods.length > 1) {
    const remove = element('button', 'btn-sm schedule-remove', '&times;');
    remove.type = 'button';
    remove.title = tr('Remove this period');
    remove.onclick = () => { schedulePeriods.splice(index, 1); commitPeriods(true); };
    head.appendChild(remove);
  }
  row.appendChild(head);

  const days = element('div', 'days-row');
  const dayBoxes = [];
  const allBox = element('input');
  allBox.type = 'checkbox';
  allBox.checked = period.days === ALL_DAYS;
  const updateDays = () => {
    period.days = dayBoxes.reduce((mask, box, day) => mask | (box.checked ? 1 << day : 0), 0);
    allBox.checked = period.days === ALL_DAYS;
    commitPeriods(false);
  };
  DAY_NAMES.forEach((name, day) => {
    const label = element('label', 'day-label');
    const box = element('input');
    box.type = 'checkbox';
    box.checked = Boolean(period.days & (1 << day));
    box.onchange = updateDays;
    dayBoxes.push(box);
    label.append(box, ' ' + tr(name));
    days.appendChild(label);
  });
  allBox.onchange = () => { dayBoxes.forEach(box => { box.checked = allBox.checked; }); updateDays(); };
  const allLabel = element('label', 'day-label');
  allLabel.append(allBox, ' ' + tr('All'));
  days.appendChild(allLabel);
  row.appendChild(days);

  for (const [key, text] of [['on', 'On time'], ['off', 'Off time']]) {
    const line = element('div', 'slider-container');
    line.appendChild(element('span', 'slider-label', tr(text)));
    const picker = element('input');
    picker.type = 'time';
    picker.value = period[key];
    picker.onchange = () => {
      if (!picker.value) return;
      period[key] = picker.value;
      commitPeriods(false);
    };
    line.appendChild(picker);
    row.appendChild(line);
  }
  return row;
}

function renderSchedulePeriods() {
  document.getElementById('scheduleWindows').replaceChildren(...schedulePeriods.map(buildPeriodRow));
  document.getElementById('scheduleAdd').disabled = schedulePeriods.length >= MAX_PERIODS;
}

function syncAgeText(seconds) {
  if (seconds < 120) return tr('just now');
  if (seconds < 3600) return tr('{0} min ago', Math.floor(seconds / 60));
  if (seconds < 86400) return tr('{0} h ago', Math.floor(seconds / 3600));
  return tr('{0} days ago', Math.floor(seconds / 86400));
}

function showScheduleStatus(schedule) {
  const status = document.getElementById('scheduleStatus');
  let text, color;
  if (!schedule.clockSet) {
    text = tr(schedule.hasInternetWifi ? 'Clock not set yet - the schedule waits, the panel stays on.'
                                       : 'No internet WiFi (setup network) - the clock cannot be set, the panel stays on.');
    color = 'var(--warn)';
  } else {
    const stale = schedule.clockSyncAge > 86400;
    text = tr('Clock {0} (synced {1})', schedule.deviceTime || '', syncAgeText(schedule.clockSyncAge));
    if (stale) text += ' - ' + tr('WiFi seems down, running on the last known time');
    if (schedule.enabled) text += ' - ' + tr(schedule.isOff ? 'panel off now' : 'panel on now');
    else text += ' - ' + tr('schedule disabled');
    color = stale ? 'var(--warn)' : 'var(--text-secondary)';
  }
  status.textContent = text;
  status.style.color = color;
}

function applySchedule(schedule) {
  if (!schedule) return;
  showScheduleStatus(schedule);
  const group = document.getElementById('scheduleGroup');
  if (group.contains(document.activeElement)) return;   // e.g. a time picker is open
  document.getElementById('scheduleEnabled').checked = Number(schedule.enabled) === 1;
  document.getElementById('offPixel').checked = Number(schedule.offPixel) === 1;
  document.getElementById('offPixelCorner').value = schedule.offPixelCorner;
  setTimezoneValue(schedule.timezone);
  if (JSON.stringify(schedule.periods) !== JSON.stringify(schedulePeriods) || !document.getElementById('scheduleWindows').children.length) {
    schedulePeriods = schedule.periods.map(period => ({ ...period }));
    renderSchedulePeriods();
  }
}

// A timezone the list does not know (set by hand or from the browser) gets its own entry.
function setTimezoneValue(timezone, label) {
  const select = document.getElementById('timezone');
  if (!timezone) return;
  if (![...select.options].some(option => option.value === timezone)) {
    let custom = select.querySelector('option[data-custom]');
    if (!custom) {
      custom = new Option('', '');
      custom.dataset.custom = '1';
      select.add(custom);
    }
    custom.value = timezone;
    custom.textContent = label || tr('Custom - {0}', timezone);
  }
  select.value = timezone;
}

// IANA zone of the browser -> POSIX TZ string for the device
const IANA_TO_POSIX = {
  'Europe/Vienna': 'CET-1CEST,M3.5.0,M10.5.0/3', 'Europe/Berlin': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Paris': 'CET-1CEST,M3.5.0,M10.5.0/3', 'Europe/Madrid': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Rome': 'CET-1CEST,M3.5.0,M10.5.0/3', 'Europe/Amsterdam': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Brussels': 'CET-1CEST,M3.5.0,M10.5.0/3', 'Europe/Zurich': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Prague': 'CET-1CEST,M3.5.0,M10.5.0/3', 'Europe/Warsaw': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Stockholm': 'CET-1CEST,M3.5.0,M10.5.0/3', 'Europe/Oslo': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/Copenhagen': 'CET-1CEST,M3.5.0,M10.5.0/3', 'Europe/Budapest': 'CET-1CEST,M3.5.0,M10.5.0/3',
  'Europe/London': 'GMT0BST,M3.5.0/1,M10.5.0', 'Europe/Dublin': 'GMT0BST,M3.5.0/1,M10.5.0',
  'Europe/Lisbon': 'WET0WEST,M3.5.0/1,M10.5.0', 'Europe/Athens': 'EET-2EEST,M3.5.0/3,M10.5.0/4',
  'Europe/Helsinki': 'EET-2EEST,M3.5.0/3,M10.5.0/4', 'Europe/Bucharest': 'EET-2EEST,M3.5.0/3,M10.5.0/4',
  'Europe/Kyiv': 'EET-2EEST,M3.5.0/3,M10.5.0/4', 'Europe/Kiev': 'EET-2EEST,M3.5.0/3,M10.5.0/4',
  'Europe/Moscow': 'MSK-3', 'America/New_York': 'EST5EDT,M3.2.0,M11.1.0', 'America/Toronto': 'EST5EDT,M3.2.0,M11.1.0',
  'America/Chicago': 'CST6CDT,M3.2.0,M11.1.0', 'America/Mexico_City': 'CST6CDT,M3.2.0,M11.1.0',
  'America/Denver': 'MST7MDT,M3.2.0,M11.1.0', 'America/Phoenix': 'MST7',
  'America/Los_Angeles': 'PST8PDT,M3.2.0,M11.1.0', 'America/Vancouver': 'PST8PDT,M3.2.0,M11.1.0',
  'America/Halifax': 'AST4ADT,M3.2.0,M11.1.0', 'America/Sao_Paulo': 'BRT3', 'America/Argentina/Buenos_Aires': 'BRT3',
  'Asia/Tokyo': 'JST-9', 'Asia/Seoul': 'KST-9', 'Asia/Shanghai': 'CST-8', 'Asia/Hong_Kong': 'CST-8',
  'Asia/Taipei': 'CST-8', 'Asia/Singapore': 'SGT-8', 'Australia/Perth': 'SGT-8', 'Asia/Kolkata': 'IST-5:30',
  'Asia/Calcutta': 'IST-5:30', 'Asia/Dubai': 'GST-4', 'Australia/Sydney': 'AEST-10AEDT,M10.1.0,M4.1.0/3',
  'Australia/Melbourne': 'AEST-10AEDT,M10.1.0,M4.1.0/3', 'Australia/Brisbane': 'AEST-10',
  'Pacific/Auckland': 'NZST-12NZDT,M9.5.0,M4.1.0/3', 'Africa/Johannesburg': 'SAST-2', 'UTC': 'UTC0', 'Etc/UTC': 'UTC0',
};

// The browser's zone, without asking for the location. Unknown zones get
// their current offset (then without daylight saving).
function detectTimezone() {
  const result = document.getElementById('detectTimezoneResult');
  let zone = '';
  try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (error) { zone = ''; }
  if (!zone) { result.textContent = tr('This browser does not tell its timezone.'); return; }
  let timezone = IANA_TO_POSIX[zone];
  if (timezone) {
    setTimezoneValue(timezone);
    result.textContent = tr('Found {0}', zone);
  } else {
    const offset = new Date().getTimezoneOffset();   // minutes behind UTC = the POSIX sign
    const hours = Math.floor(Math.abs(offset) / 60), minutes = Math.abs(offset) % 60;
    timezone = 'LOC' + (offset < 0 ? '-' : '') + hours + (minutes ? ':' + String(minutes).padStart(2, '0') : '');
    setTimezoneValue(timezone, tr('{0} (fixed offset, no daylight saving)', zone));
    result.textContent = tr('Found {0} - using its current offset, without daylight saving.', zone);
  }
  sendSchedule({ timezone });
}

/* ---------------- state from the device ---------------- */

function applyState(state) {
  settings = state.settings;
  panel = state.panel;
  document.getElementById('ip-display').textContent = deviceInfo.hostname + '.local  ' + state.ip;
  if (state.restartPending) showRebootNote();
  if (state.panelFellBack && !state.restartPending) {   // hub75.ino: the saved panel values did not start
    document.getElementById('rebootNote').textContent = tr('The panels could not start with the saved values (too many panels / too high bit depth for the RAM). ' +
      'They run with {0} panel(s) and safer values for now. Change the values, press Save settings and reboot.', state.panelCountRunning);
  }
  applySchedule(state.schedule);
  if (typeof PixelEditor !== 'undefined') PixelEditor.applyState(state);   // the Pixels tab (pixel_editor.js)
  if (state.panelUnsaved) {
    setPanelSaveNote(UNSAVED_TEXT);
  }

  const values = Object.assign({}, settings, panel);
  for (const key in controlElements) {
    const { input, valueLabel, def } = controlElements[key];
    if (values[key] === undefined || document.activeElement === input) continue;
    if (key in pending.settings || key in pending.panel) continue;   // an edit not sent yet
    if (def.type === 'checkbox') { input.checked = Number(values[key]) === 1; continue; }
    input.value = values[key];
    if (valueLabel) valueLabel.textContent = formatValue(def, Number(values[key]));
  }
  updateControlVisibility();
}

let deviceLoaded = false;
let stateRequest = 0;   // a slow poll must not undo what a newer request brought
async function fetchState(force) {
  // do not overwrite what someone is just editing
  if (!force && Date.now() - lastEditAt < 3000) return;
  const requestNumber = ++stateRequest;
  let state;
  try { state = await get('/state'); }
  catch (e) { return; }   // the note on top says so; the next poll tries again
  if (requestNumber !== stateRequest) return;
  applyState(state);
  if (!deviceLoaded) { deviceLoaded = true; await loadDeviceInfo(); applyState(await get('/state')); }
}

/* ---------------- download ---------------- */

function downloadText(filename, text, type) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

function downloadJson(filename, data) {
  downloadText(filename, JSON.stringify(data), 'application/json');
}

/* ---------------- module layout: columns, drag a module by its heading ---------------- */
// The modules (every .control-group in .panels) live in
// as many column divs as fit. The order is saved in this browser for each column
// count: { "2": [["Colors", "Image"], ["Presets", ...]], ... }. A module
// missing from a saved order (new in a firmware update) goes to the shortest
// column, names that no longer exist are skipped.
// the settings view keeps its own order
const LAYOUT_STORAGE_KEY = 'brightByteModuleLayout' + (SETTINGS_PAGE ? 'Settings' : '');
const COLUMN_MIN_WIDTH = 340, COLUMN_GAP = 15;
let moduleList = [];      // in the default (page) order
let columnCount = 0;

function moduleName(group) { return group.dataset.collapse; }

// Every board's page starts with this order (the layout of bright1814 on
// 2026-11-18, 4 columns; fewer or more columns keep its order). A browser
// with its own saved order keeps that; Reset module order comes back here.
const DEFAULT_MODULE_LAYOUTS = {
  main: { 4: [['Playback'], ['Display'], [], []], last: 4 },
  settings: { 4: [['WiFi', 'Board'], ['Image'], ['Dithering'], ['Panel settings', 'Schedule', 'Motion sensor']], last: 4 },
};

// modules renamed since: an order saved under the old name keeps its place
const RENAMED_MODULES = { Brightness: 'Image' };

function loadLayouts() {
  const fallback = () => JSON.parse(JSON.stringify(DEFAULT_MODULE_LAYOUTS[SETTINGS_PAGE ? 'settings' : 'main']));
  let layouts;
  try { layouts = JSON.parse(localStorage.getItem(LAYOUT_STORAGE_KEY)); } catch (e) { layouts = null; }
  if (!layouts || typeof layouts !== 'object') return fallback();
  for (const columns of Object.values(layouts)) {
    if (!Array.isArray(columns)) continue;
    for (const column of columns) {
      if (Array.isArray(column)) column.forEach((name, i) => { if (RENAMED_MODULES[name]) column[i] = RENAMED_MODULES[name]; });
    }
  }
  return layouts;
}

function saveLayouts(layouts) {
  try { localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layouts)); } catch (e) { /* private window */ }
}

function columnDivs() { return [...document.querySelectorAll('.module-columns > .module-column')]; }

function fittingColumnCount() {
  const width = document.getElementById(SETTINGS_PAGE ? 'settingsColumns' : 'moduleColumns').clientWidth;
  return Math.max(1, Math.min(moduleList.length, Math.floor((width + COLUMN_GAP) / (COLUMN_MIN_WIDTH + COLUMN_GAP))));
}

function saveModuleLayout() {
  const layouts = loadLayouts();
  layouts[columnCount] = columnDivs().map(c => [...c.children].filter(g => g.classList.contains('control-group')).map(moduleName));
  layouts.last = columnCount;
  saveLayouts(layouts);
}

// order: list of module names, filled down column 1, then column 2, ...
// with about the same height in every column (like CSS columns did)
function fillColumnsInOrder(columns, groups) {
  columns[0].append(...groups);      // measured at the real column width
  const heights = groups.map(g => g.offsetHeight + COLUMN_GAP);
  const target = heights.reduce((a, b) => a + b, 0) / columns.length;
  let col = 0, sum = 0;
  groups.forEach((g, i) => {
    if (col < columns.length - 1 && sum > 0 && sum + heights[i] / 2 > target) { col++; sum = 0; }
    columns[col].appendChild(g);
    sum += heights[i];
  });
}

function shortestColumn(columns) {
  return columns.reduce((a, b) => (b.offsetHeight < a.offsetHeight ? b : a));
}

function layoutModules(force) {
  const count = fittingColumnCount();
  if (count === columnCount && !force) return;
  columnCount = count;
  const holder = document.getElementById(SETTINGS_PAGE ? 'settingsColumns' : 'moduleColumns');
  holder.textContent = '';
  const columns = [];
  for (let i = 0; i < count; i++) columns.push(holder.appendChild(element('div', 'module-column')));
  const byName = new Map(moduleList.map(g => [moduleName(g), g]));
  const layouts = loadLayouts();
  const saved = Array.isArray(layouts[count]) ? layouts[count] : null;
  if (saved && saved.length === count) {
    const placed = new Set();
    saved.forEach((names, i) => {
      for (const name of Array.isArray(names) ? names : []) {
        const g = byName.get(name);
        if (g && !placed.has(g)) { columns[i].appendChild(g); placed.add(g); }
      }
    });
    for (const g of moduleList) if (!placed.has(g)) shortestColumn(columns).appendChild(g);
    return;
  }
  // no order saved for this column count: keep the order of another one, if any
  let order = moduleList;
  const other = layouts[layouts.last];
  if (Array.isArray(other)) {
    const names = other.flat();
    order = [...moduleList].sort((a, b) => {
      const ia = names.indexOf(moduleName(a)), ib = names.indexOf(moduleName(b));
      return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib);
    });
  }
  fillColumnsInOrder(columns, order);
}

function resetModuleLayout() {
  try { localStorage.removeItem(LAYOUT_STORAGE_KEY); } catch (e) { /* private window */ }
  layoutModules(true);
}

// Drag: mouse / pen move the module after a few pixels; on a touch screen hold
// the heading for a moment first, so a swipe over a heading still scrolls.
let moduleDrag = null;

function startModuleDrag(d) {
  const rect = d.group.getBoundingClientRect();
  d.dx = d.x - rect.left;
  d.dy = d.y - rect.top;
  d.placeholder = element('div', 'module-placeholder');
  d.placeholder.style.height = rect.height + 'px';
  d.group.parentNode.insertBefore(d.placeholder, d.group);
  d.group.style.width = rect.width + 'px';
  d.group.classList.add('module-dragging');
  document.body.classList.add('module-drag-active');
  d.active = true;
  moveModuleDrag(d);
  const scroll = () => {
    if (!d.active) return;
    const edge = 50;
    if (d.y < edge) window.scrollBy(0, -Math.ceil((edge - d.y) / 4));
    else if (d.y > innerHeight - edge) window.scrollBy(0, Math.ceil((d.y - innerHeight + edge) / 4));
    placeModulePlaceholder(d);
    requestAnimationFrame(scroll);
  };
  requestAnimationFrame(scroll);
}

function moveModuleDrag(d) {
  d.group.style.left = (d.x - d.dx) + 'px';
  d.group.style.top = (d.y - d.dy) + 'px';
  placeModulePlaceholder(d);
}

// the placeholder goes into the column under the pointer, before the first module
// whose middle is below the pointer
function placeModulePlaceholder(d) {
  let best = null, bestDist = Infinity;
  for (const c of columnDivs()) {
    const r = c.getBoundingClientRect();
    const dist = d.x < r.left ? r.left - d.x : d.x > r.right ? d.x - r.right : 0;
    if (dist < bestDist) { best = c; bestDist = dist; }
  }
  if (!best) return;
  let before = null;
  for (const g of best.children) {
    if (g === d.placeholder || g === d.group) continue;
    const r = g.getBoundingClientRect();
    if (d.y < r.top + r.height / 2) { before = g; break; }
  }
  if (d.placeholder.parentNode !== best || d.placeholder.nextSibling !== before) best.insertBefore(d.placeholder, before);
}

function endModuleDrag(cancelled) {
  const d = moduleDrag;
  moduleDrag = null;
  if (!d) return;
  clearTimeout(d.timer);
  if (!d.active) return;
  d.active = false;
  d.placeholder.replaceWith(d.group);
  d.group.classList.remove('module-dragging');
  d.group.style.left = d.group.style.top = d.group.style.width = '';
  document.body.classList.remove('module-drag-active');
  d.group.dataset.justDragged = '1';
  setTimeout(() => { delete d.group.dataset.justDragged; }, 0);   // the click after pointerup comes before this
  if (!cancelled) saveModuleLayout();
}

function initModuleDrag(group) {
  const heading = group.querySelector(':scope > h2');
  heading.title = heading.title || tr('Click: fold / unfold. Drag: move the module');
  if (!heading.querySelector(':scope > .module-grip')) heading.appendChild(element('span', 'module-grip'));   // glyph from CSS, keeps textContent clean
  heading.addEventListener('pointerdown', e => {
    if (e.button !== 0 || moduleDrag || e.target.closest('input, button, select, a, label')) return;
    const d = moduleDrag = { group, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, id: e.pointerId, touch: e.pointerType === 'touch', active: false };
    if (d.touch) d.timer = setTimeout(() => { if (moduleDrag === d) startModuleDrag(d); }, 350);
  });
}

window.addEventListener('pointermove', e => {
  const d = moduleDrag;
  if (!d || e.pointerId !== d.id) return;
  d.x = e.clientX; d.y = e.clientY;
  if (d.active) { e.preventDefault(); moveModuleDrag(d); return; }
  const moved = Math.hypot(d.x - d.x0, d.y - d.y0);
  if (d.touch) { if (moved > 8) endModuleDrag(true); }   // a swipe: let the page scroll
  else if (moved > 6) startModuleDrag(d);
});
window.addEventListener('pointerup', e => { if (moduleDrag && e.pointerId === moduleDrag.id) endModuleDrag(false); });
window.addEventListener('pointercancel', e => { if (moduleDrag && e.pointerId === moduleDrag.id) endModuleDrag(false); });
// while a module is dragged by touch the page must not scroll
window.addEventListener('touchmove', e => { if (moduleDrag && moduleDrag.active) e.preventDefault(); }, { passive: false });
window.addEventListener('resize', () => { if (!moduleDrag) layoutModules(false); });

function initModuleLayout() {
  moduleList = [...document.querySelectorAll('.panels .control-group:not(.wide-group)')]
    .filter(g => !g.closest(SETTINGS_PAGE ? "[data-on='main']" : "[data-on='settings']"));
  for (const g of moduleList) {
    if (!g.dataset.collapse) g.dataset.collapse = g.querySelector(':scope > h2').textContent.trim();
    initModuleDrag(g);
  }
  layoutModules(true);
}

/* ---------------- random colors and modals ---------------- */

function openModal(id) {
  document.getElementById(id).style.display = 'block';
}

function closeModal(id) {
  document.getElementById(id).style.display = 'none';
}

// a click on the dimmed area around the settings closes them
document.getElementById('settingsModal').addEventListener('mousedown', e => {
  if (e.target === e.currentTarget) closeModal('settingsModal');
});

buildControls();
initCollapsibleSections();
initModuleLayout();
fetchState(true);
// not while the tab is hidden: every request pauses the panels for a moment
setInterval(() => { if (!document.hidden) fetchState(false); }, 5000);

/* ---------------- Motion: what the sensor sees, live ---------------- */

// shown under the Motion heading; /motion is asked 4 times a second, only
// while Motion is on and its section is open
function showMotion(motion) {
  const readout = document.getElementById('motionReadout');
  if (!readout || !motion) return;
  const pressed = [motion.buttonUp && 'UP', motion.buttonDown && 'DOWN'].filter(Boolean);
  const buttons = motion.buttonUp === undefined ? '' : '\n' + tr('buttons: {0}', pressed.join(' + ') || tr('none pressed'));
  if (!motion.enabled) { readout.textContent = tr('Off: UP on the board switches it (the pen) on.') + buttons; return; }
  if (!motion.found) { readout.textContent = tr('No motion sensor found on this board.') + buttons; return; }
  if (!motion.acceleration) { readout.textContent = tr('Starting the sensor...') + buttons; return; }
  const n = v => (v >= 0 ? ' ' : '') + Number(v).toFixed(1);
  const [x, y, z] = motion.acceleration;
  let text = tr('acceleration') + ' x ' + n(x) + '  y ' + n(y) + '  z ' + n(z) + ' m/s2\n' +
    tr('tilt') + ' x ' + motion.tiltX + '  y ' + motion.tiltY + ' ' + tr('degrees');
  if (motion.penX !== undefined) text += '\n' + tr('pen') + ' x ' + Math.round(motion.penX) + '  y ' + Math.round(motion.penY);
  readout.textContent = text + buttons;
}

let motionPolling = false;
setInterval(async () => {
  const readout = document.getElementById('motionReadout');
  if (!SETTINGS_PAGE || !readout || motionPolling || document.hidden) return;
  const group = readout.closest('.control-group');
  if (group && group.classList.contains('collapsed')) return;
  motionPolling = true;
  try { showMotion(await get('/motion')); }
  catch (e) { /* the note on top says so */ }
  finally { motionPolling = false; }
}, 250);

buildWifiBoxes();
