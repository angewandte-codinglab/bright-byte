/*
 * bright-byte firmware updater
 *
 * Talks to the board over Web Serial with esptool-js (vendor/), the same
 * protocol esptool.py and PlatformIO use. Flash layout = partitions.csv:
 *
 *   0x0000    bootloader          0xe000   otadata (which app slot boots)
 *   0x8000    partition table     0x10000  app0 (the firmware)
 *   0x670000  storage (LittleFS: drawings, settings, wifi, name), 1.5 MB
 *
 * An update writes bootloader, partition table, otadata and app0, never the
 * storage (drawings, settings, /device.json with the id and boot color):
 *   - the board's own partition table is read first; a firmware that would
 *     move or resize the storage is refused (the board would format it)
 *   - no part may reach into the storage (a merged image is cut before it,
 *     if what is cut is only empty padding, else refused)
 *   - the storage is copied before (the copy is compared with the MD5 the board
 *     works out itself) and its MD5 checked after the update; if it differs, the
 *     copy is written back and checked again
 *   - a board whose partition table can not be read counts as a board with
 *     drawings at the usual place: they are copied and checked the same way
 * Without hardware: open the page with ?mock (or from file://).
 */
'use strict';

const MOCK = location.protocol === 'file:' || new URLSearchParams(location.search).has('mock');
const ESPTOOL_URL = './vendor/esptool-js-0.5.7.js';
const MANIFEST_URL = 'firmware/manifest.json';
const USB_FILTERS = [{ usbVendorId: 0x303a }, { usbVendorId: 0x239a }];   // Espressif, Adafruit
const FLASH_BAUD = 921600;
const MONITOR_BAUD = 115200;

// defaults from partitions.csv; a build in the manifest can override them
const LAYOUT = {
    otadata: { address: 0xe000, size: 0x2000 },
    app: { address: 0x10000, size: 0x330000 },
    storage: { address: 0x670000, size: 0x180000 },
};

const LANG_NAMES = { en: 'english', de: 'deutsch' };

const state = {
    esptool: null,
    port: null,
    portInfo: null,
    transport: null,
    loader: null,
    connected: false,       // in the bootloader, ready to flash
    chip: '',
    unfit: '',             // why nothing may be written to this board (another chip, too little flash)
    flashKb: 0,
    busy: false,
    manifest: null,
    build: null,
    fileBytes: null,
    restoreBytes: null,
    restoreName: '',
    rescue: null,           // { mac, name, bytes }: the good copy, while the storage on that board is damaged
    flashed: false,
    flashResult: null,      // [kind, text] of the last update, shown until the next connect
    listening: false,
    listenWanted: false,
    listenTask: null,       // the running listener, until it let go of the port
    reader: null,
};

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ---------------- small helpers ---------------- */

function setStatus(id, kind, text) {
    const el = $(id);
    el.className = 'status' + (kind ? ' ' + kind : '');
    el.textContent = text;
}

function formatBytes(n) {
    if (n >= 1048576) return (n / 1048576).toFixed(n >= 10485760 ? 0 : 2) + ' mb';
    if (n >= 1024) return Math.round(n / 1024) + ' kb';
    return n + ' b';
}

function hex(n) { return '0x' + n.toString(16); }

function stamp() {
    const d = new Date();
    const p = (v) => String(v).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function bytesToBinaryString(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return out;
}

async function sha256Hex(bytes) {
    if (!(crypto && crypto.subtle)) return null;
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function saveFile(bytes, name) {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function errorMessage(error) {
    const text = (error && (error.message || String(error))) || 'unknown error';
    return text.replace(/^Error:\s*/, '');
}

/* ---------------- console ---------------- */

const MAX_LINES = 1500;
let partialLine = null;

function log(text, kind) {
    const box = $('console');
    const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 4;
    const line = document.createElement('div');
    if (kind) line.className = 'line-' + kind;
    line.textContent = text;
    box.appendChild(line);
    partialLine = null;
    while (box.childNodes.length > MAX_LINES) box.firstChild.remove();
    if (atBottom) box.scrollTop = box.scrollHeight;
}

function logPartial(text) {   // esptool writes progress without a newline
    if (!partialLine) { log(''); partialLine = $('console').lastChild; }
    partialLine.textContent += text;
}

function clearConsole() { $('console').textContent = ''; partialLine = null; }

async function copyConsole() {
    const text = Array.from($('console').childNodes, (n) => n.textContent).join('\n');
    try { await navigator.clipboard.writeText(text); log('(console copied)', 'me'); }
    catch (e) { log('copy failed: ' + errorMessage(e), 'bad'); }
}

const terminal = {
    clean() {},
    writeLine(text) { log(text); },
    write(text) { logPartial(text); },
};

/* ---------------- ui state ---------------- */

function firmwareReady() {
    const source = document.querySelector('input[name=source]:checked').value;
    return source === 'release' ? !!state.build : !!state.fileBytes;
}

function updateUi() {
    const serialOk = MOCK || ('serial' in navigator && window.isSecureContext);
    const busy = state.busy;
    $('btnConnect').hidden = state.connected;
    $('btnConnect').disabled = busy || !serialOk;
    $('btnDisconnect').hidden = !state.connected;
    $('btnDisconnect').disabled = busy;
    $('btnFlash').disabled = busy || !state.connected || !!state.unfit || !firmwareReady();
    $('btnBackup').disabled = busy || !state.connected;
    $('btnRestore').disabled = busy || !state.connected || !!state.unfit || !state.restoreBytes;
    $('btnListen').disabled = busy || state.connected || !state.port;
    $('btnListen').textContent = state.listenWanted ? 'stop listening' : 'listen';
    $('btnRestart').disabled = busy || !state.listening;
    $('buildSelect').disabled = busy;
    document.querySelectorAll('input[name=source], #fileInput, #fileKind, #restoreInput, #backupFirst')
        .forEach((el) => { el.disabled = busy; });

    if (!busy) {
        if (state.flashResult) setStatus('flashStatus', state.flashResult[0], state.flashResult[1]);
        else if (!state.connected) setStatus('flashStatus', '', 'connect a board and choose a firmware');
        else if (state.unfit) setStatus('flashStatus', 'bad', 'no update for this board: ' + state.unfit);
        else if (!firmwareReady()) setStatus('flashStatus', '', 'choose a firmware in step 2');
        else setStatus('flashStatus', '', 'ready - ' + firmwareSummary());
        if (!state.connected) setStatus('backupStatus', '', 'connect a board first');
        else if ($('backupStatus').textContent === 'connect a board first') setStatus('backupStatus', '', 'ready');
    }

    // steps in the header
    const done = { connect: state.connected || state.flashed, firmware: firmwareReady(), update: state.flashed && !state.connected };
    let currentSet = false;
    document.querySelectorAll('#steps li').forEach((li) => {
        const step = li.dataset.step;
        li.classList.toggle('done', !!done[step]);
        const current = !done[step] && !currentSet;
        li.classList.toggle('current', current);
        if (current) currentSet = true;
    });
}

function firmwareSummary() {
    const source = document.querySelector('input[name=source]:checked').value;
    const what = source === 'release'
        ? `${state.build.version} (${LANG_NAMES[state.build.lang] || state.build.lang})`
        : $('fileInput').files[0].name;
    return 'write ' + what + ', keep the storage';
}

function setBusy(busy) {
    state.busy = busy;
    updateUi();
}

window.addEventListener('beforeunload', (event) => {
    if (state.busy) { event.preventDefault(); event.returnValue = ''; }
});

/* ---------------- esptool-js ---------------- */

async function esptool() {
    if (!state.esptool) state.esptool = MOCK ? MockEsptool : await import(ESPTOOL_URL);
    return state.esptool;
}

/* ---------------- 1 board ---------------- */

async function connectBoard() {
    $('boardError').textContent = '';
    if (state.listenTask) await stopListen();
    let port;
    try {
        port = MOCK ? new MockPort() : await navigator.serial.requestPort({ filters: USB_FILTERS });
    } catch (error) {
        if (error && error.name === 'NotFoundError') return;   // the list was closed without a choice
        $('boardError').textContent = errorMessage(error);
        return;
    }
    state.port = port;
    state.portInfo = port.getInfo ? port.getInfo() : {};
    state.flashResult = null;
    setBusy(true);
    setStatus('boardStatus', 'wait', 'connecting - putting the board into its bootloader ...');
    log('> connect', 'me');
    try {
        const { ESPLoader, Transport } = await esptool();
        state.transport = new Transport(port);   // no tracing: it keeps a hex dump of every transfer
        state.loader = new ESPLoader({ transport: state.transport, baudrate: FLASH_BAUD, romBaudrate: 115200, terminal });
        const description = await state.loader.main();
        state.chip = state.loader.chip.CHIP_NAME;
        state.flashKb = await state.loader.getFlashSize();
        const mac = await state.loader.chip.readMac(state.loader);
        state.connected = true;

        $('boardFacts').hidden = false;
        $('factChip').textContent = description;
        $('factFlash').textContent = state.flashKb ? (state.flashKb / 1024) + ' mb' : 'unknown';
        $('factMac').textContent = mac;
        $('factUsb').textContent = usbLabel(state.portInfo);
        $('boardAddress').hidden = true;
        $('boardHint').hidden = true;

        const problems = [];
        if (state.chip !== 'ESP32-S3') problems.push(`this is an ${state.chip.toLowerCase()}, bright-byte runs on the esp32-s3 only`);
        if (state.flashKb && state.flashKb < 8192) problems.push(`only ${state.flashKb / 1024} mb flash, bright-byte needs 8 mb`);
        state.unfit = problems.join('; ');
        if (state.unfit) setStatus('boardStatus', 'bad', `connected, but ${state.unfit}. nothing can be written to it, a backup can be read`);
        else if (rescueOfThisBoard()) setStatus('boardStatus', 'bad', 'connected - the drawings of this board still have to be put back: "write backup to board"');
        else if (!state.flashKb) setStatus('boardStatus', 'wait', 'connected, but the size of its flash is unknown (bright-byte needs 8 mb)');
        else setStatus('boardStatus', 'ok', 'connected - in its bootloader, ready to update (the panels are paused)');
        log('connected: ' + description, 'ok');
    } catch (error) {
        log('connect failed: ' + errorMessage(error), 'bad');
        await closeTransport();
        state.connected = false;
        setStatus('boardStatus', 'bad', 'not connected - the board did not answer');
        $('boardError').textContent = connectAdvice(error);
        $('boardHint').hidden = false;
    }
    setBusy(false);
}

function boardMac() { return $('factMac').textContent || 'board'; }
function rescueOfThisBoard() { return state.rescue && state.rescue.mac === boardMac() ? state.rescue : null; }

function usbLabel(info) {
    if (!info || !info.usbVendorId) return 'serial port';
    const id = hex(info.usbVendorId) + ':' + hex(info.usbProductId || 0);
    if (info.usbVendorId === 0x303a) return 'espressif usb (' + id + ')';
    if (info.usbVendorId === 0x239a) return 'adafruit usb (' + id + ')';
    return id;
}

function connectAdvice(error) {
    const text = errorMessage(error);
    if (/open|busy|access/i.test(text)) {
        return text + '. another program has the port open (arduino serial monitor, platformio monitor, a terminal). close it and connect again.';
    }
    return text + '. put the board into its bootloader by hand: hold boot, press reset, let go of boot, then connect again.';
}

async function closeTransport() {
    try { if (state.transport) await state.transport.disconnect(); } catch (e) { /* already closed */ }
    state.transport = null;
    state.loader = null;
}

async function disconnectBoard(quiet) {
    setBusy(true);
    try {
        if (state.loader) {
            await state.loader.after('hard_reset');
            log('board restarted into its firmware', 'ok');
        }
    } catch (error) {
        log('restart failed: ' + errorMessage(error) + ' (press reset on the board)', 'warn');
    }
    await closeTransport();
    state.connected = false;
    if (!quiet) setStatus('boardStatus', '', 'disconnected - the board runs its firmware again');
    setBusy(false);
}

/* ---------------- 2 firmware ---------------- */

async function loadManifest() {
    try {
        const response = await fetch(MANIFEST_URL, { cache: 'no-cache' });
        if (!response.ok) throw new Error('http ' + response.status);
        state.manifest = await response.json();
    } catch (error) {
        if (MOCK) state.manifest = MOCK_MANIFEST;
        else {
            state.manifest = { builds: [] };
            log('no firmware/manifest.json on this site (' + errorMessage(error) + ')', 'warn');
        }
    }
    const builds = state.manifest.builds || [];
    const select = $('buildSelect');
    select.textContent = '';
    builds.forEach((build, index) => {
        const option = document.createElement('option');
        option.value = index;
        option.textContent = `${build.version} - ${build.date} - ${LANG_NAMES[build.lang] || build.lang}`;
        select.appendChild(option);
    });
    if (!builds.length) {
        setStatus('manifestStatus', 'bad', 'no firmware on this site yet - choose "own file", or build one with tools/build_flasher.py');
        select.hidden = true;
        $('buildFacts').hidden = true;
        state.build = null;
    } else {
        // newest build in the browser's language, else the newest
        const lang = (navigator.language || 'en').slice(0, 2);
        const newest = builds[0].version;
        const match = builds.findIndex((b) => b.version === newest && b.lang === lang);
        select.value = String(match >= 0 ? match : 0);
        buildChanged();
    }
    updateUi();
}

function buildChanged() {
    const build = state.manifest.builds[Number($('buildSelect').value)];
    state.build = build;
    const size = build.files.reduce((sum, f) => sum + f.size, 0);
    $('factBuilt').textContent = build.date + (build.commit ? ' - ' + build.commit : '');
    $('factLang').textContent = LANG_NAMES[build.lang] || build.lang;
    $('factSize').textContent = formatBytes(size) + ' in ' + build.files.length + ' parts';
    setStatus('manifestStatus', 'ok', build.version === state.manifest.builds[0].version ? 'newest release' : 'older release');
    updateUi();
}

function sourceChanged() {
    const source = document.querySelector('input[name=source]:checked').value;
    $('releaseBox').hidden = source !== 'release';
    $('fileBox').hidden = source !== 'file';
    updateUi();
}

async function fileChanged() {
    const file = $('fileInput').files[0];
    state.fileBytes = null;
    if (!file) { setStatus('fileStatus', '', 'no file chosen'); updateUi(); return; }
    if (/merged|factory/i.test(file.name) && $('fileKind').value === 'app' && !fileChanged.kindTouched) {
        $('fileKind').value = 'merged';
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const kind = $('fileKind').value;
    const problem = checkImage(bytes, kind);
    if (problem) setStatus('fileStatus', 'bad', problem);
    else {
        state.fileBytes = bytes;
        setStatus('fileStatus', 'ok', `${formatBytes(bytes.length)} - ${kind === 'app' ? 'written to ' + hex(LAYOUT.app.address) : 'written from 0x0'}`);
    }
    updateUi();
}
document.addEventListener('change', (e) => { if (e.target.id === 'fileKind') fileChanged.kindTouched = true; });

function checkImage(bytes, kind) {
    if (bytes.length < 1024) return 'too small for a firmware (' + bytes.length + ' bytes)';
    if (bytes[0] !== 0xe9) return 'not an esp32 firmware image (it must start with byte 0xe9)';
    if (kind === 'app' && bytes.length > LAYOUT.app.size) return `too big for the app slot (${formatBytes(bytes.length)} of ${formatBytes(LAYOUT.app.size)})`;
    if (kind === 'merged' && bytes.length > 8 * 1048576) return 'bigger than the 8 mb flash';
    if (kind === 'merged') {
        // written from 0x0, over the bootloader and the partition table: without its own table the board would not start
        const app = parsePartitionTable(bytes.subarray(PARTITION_TABLE.address, PARTITION_TABLE.address + PARTITION_TABLE.size)).find((e) => e.type === 0);
        if (!app) return 'not a merged image (no partition table at 0x8000) - for a firmware.bin choose "app only"';
        if (bytes.length <= app.offset || bytes[app.offset] !== 0xe9) return `this merged image has no firmware at ${hex(app.offset)}`;
    }
    if (kind === 'app' && bytes.length > 0x8000 && bytes[0x8000] === 0xaa && bytes[0x8001] === 0x50) {
        return 'this looks like a merged image (partition table at 0x8000) - choose "merged image"';
    }
    return '';
}

/* the parts to write: [{ name, address, bytes }] */
async function firmwareParts() {
    const source = document.querySelector('input[name=source]:checked').value;
    if (source === 'file') {
        if ($('fileKind').value === 'merged') return [{ name: 'merged image', address: 0, bytes: state.fileBytes }];
        // empty otadata: the bootloader starts app0, even if the board ran app1 after an update over wifi
        return [
            { name: 'otadata', address: LAYOUT.otadata.address, bytes: new Uint8Array(LAYOUT.otadata.size).fill(0xff) },
            { name: 'app', address: LAYOUT.app.address, bytes: state.fileBytes },
        ];
    }
    const parts = [];
    for (const file of state.build.files) {
        setStatus('flashStatus', 'wait', `downloading ${file.name} (${formatBytes(file.size)}) ...`);
        const bytes = MOCK && !file.path ? (file.name === 'partitions' ? mockTable(file.size) : mockBytes(file.size)) : await fetchBytes(file.path);
        if (bytes.length !== file.size) throw new Error(`${file.name}: got ${bytes.length} bytes, expected ${file.size}`);
        if (file.sha256) {
            const sum = await sha256Hex(bytes);
            if (sum && sum !== file.sha256) throw new Error(`${file.name} is damaged (sha-256 does not match). reload the page and try again.`);
        }
        parts.push({ name: file.name, address: file.address, bytes });
    }
    return parts;
}

async function fetchBytes(path) {
    const response = await fetch(path, { cache: 'no-cache' });
    if (!response.ok) throw new Error(`could not download ${path} (http ${response.status})`);
    return new Uint8Array(await response.arrayBuffer());
}

/* ---------------- 3 update ---------------- */

const PARTITION_TABLE = { address: 0x8000, size: 0xc00 };

// esp-idf partition table: 32-byte entries (0xaa 0x50, type, subtype, offset, size, label)
function parsePartitionTable(bytes) {
    const entries = [];
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let at = 0; at + 32 <= bytes.length; at += 32) {
        if (bytes[at] !== 0xaa || bytes[at + 1] !== 0x50) break;
        let label = '';
        for (let i = 12; i < 28 && bytes[at + i]; i++) label += String.fromCharCode(bytes[at + i]);
        entries.push({ type: bytes[at + 2], subtype: bytes[at + 3], offset: view.getUint32(at + 4, true), size: view.getUint32(at + 8, true), label });
    }
    return entries;
}

// the data partition LittleFS lives in (spiffs or littlefs subtype)
function storageEntry(entries) {
    return entries.find((e) => e.type === 1 && (e.subtype === 0x82 || e.subtype === 0x83)) || null;
}

function newPartitionTable(parts) {
    for (const part of parts) {
        const at = PARTITION_TABLE.address - part.address;
        if (at >= 0 && at + 32 <= part.bytes.length) {
            const entries = parsePartitionTable(part.bytes.subarray(at, at + PARTITION_TABLE.size));
            if (entries.length) return entries;
        }
    }
    return null;   // app only: the board keeps its table
}

/* Reads flash and compares it with the MD5 the board works out itself: esptool-js
   does not check what arrives, and a damaged copy must never be written back. */
async function readChecked(address, size, onProgress) {
    for (let attempt = 1; ; attempt++) {
        const bytes = await state.loader.readFlash(address, size, onProgress);
        const expected = String(await state.loader.flashMd5sum(address, size)).toLowerCase();
        if (bytes.length === size && md5Bytes(bytes) === expected) return bytes;
        if (attempt === 2) throw new Error(`reading ${hex(address)} went wrong twice (the data does not match the board's md5) - try another cable or usb port`);
        log(`reading ${hex(address)} went wrong (md5 does not match), once more`, 'warn');
    }
}

async function readBoardTable() {
    return parsePartitionTable(await readChecked(PARTITION_TABLE.address, PARTITION_TABLE.size));
}

/* Where the board's storage is, and whether this firmware leaves it there.
   Returns the storage { address, size }, or null for a board whose partition
   table has none. No readable table (new, or an update stopped half way): the
   drawings may still be at the usual place, so that is what is returned. */
async function checkStorageStays(parts) {
    setStatus('flashStatus', 'wait', 'reading the partition table of the board ...');
    const current = await readBoardTable();
    const now = storageEntry(current);
    const table = newPartitionTable(parts);
    if (table) {
        const next = storageEntry(table);
        if (now && (!next || next.offset !== now.offset || next.size !== now.size)) {
            throw new Error(`this firmware puts the storage at ${next ? hex(next.offset) + ' (' + formatBytes(next.size) + ')' : 'no place'}, ` +
                `the board has it at ${hex(now.offset)} (${formatBytes(now.size)}). the board would format it and lose its drawings, id and boot color, ` +
                'so nothing was written. update this board with tools/flash.py, which copies the drawings over wifi and puts them back');
        }
    } else {
        if (!current.length) throw new Error('the partition table of the board is empty or damaged, with the app alone it would not start - flash a release or a merged image instead');
        const app0 = current.find((e) => e.type === 0 && e.offset === LAYOUT.app.address);
        const app = parts.find((p) => p.address === LAYOUT.app.address);
        if (!app0) throw new Error(`the board has no app slot at ${hex(LAYOUT.app.address)} - flash a release or a merged image instead`);
        if (app && app.bytes.length > app0.size) throw new Error(`the firmware (${formatBytes(app.bytes.length)}) is bigger than the app slot of the board (${formatBytes(app0.size)})`);
    }
    if (!current.length) {
        const next = storageEntry(table);
        if (!next || next.offset !== LAYOUT.storage.address || next.size !== LAYOUT.storage.size) {
            throw new Error('the partition table of the board is empty or damaged, and this firmware does not have the storage at the usual place ' +
                `(${hex(LAYOUT.storage.address)}). drawings on the board could be lost, so nothing was written. flash a release first`);
        }
        log('no partition table on the board (new, or an update that stopped half way) - the usual place of the storage is copied and checked', 'warn');
        return { ...LAYOUT.storage };
    }
    return now ? { address: now.offset, size: now.size } : null;
}

/* No part may write into the storage. Empty padding (0xff) that reaches into it
   is cut off; real data there means the image is not made for this board. */
function keepOutOfStorage(parts, storage) {
    const end = storage.address + storage.size;
    return parts.map((part) => {
        const from = part.address;
        const to = part.address + part.bytes.length;
        if (to <= storage.address || from >= end) return part;
        if (from >= storage.address) throw new Error(`${part.name} would be written into the storage (${hex(from)}) - refused, the drawings would be overwritten`);
        const cut = storage.address - from;
        if (!part.bytes.subarray(cut).every((b) => b === 0xff)) {
            throw new Error(`${part.name} holds data for ${hex(storage.address)} and beyond, where the drawings are - refused. use firmware.bin instead`);
        }
        log(`${part.name}: ${formatBytes(part.bytes.length - cut)} of empty padding before the storage left out`);
        return { ...part, bytes: part.bytes.subarray(0, cut) };
    });
}

async function readStorage(storage, statusId) {
    const { address, size } = storage;
    $('backupProgress').hidden = false;
    const report = (got) => {
        const percent = Math.floor(got / size * 100);
        $('backupBar').style.width = percent + '%';
        $('backupText').textContent = `${percent} % - ${formatBytes(got)} of ${formatBytes(size)}`;
        setStatus(statusId, 'wait', `copying the storage (drawings, id, boot color) - ${percent} % ...`);
    };
    report(0);
    log(`reading storage ${hex(address)} (${formatBytes(size)})`);
    const bytes = await readChecked(address, size, (packet, got) => report(got));
    report(size);
    return bytes;
}

function saveBackupFile(bytes) {
    const mac = boardMac().replace(/:/g, '');
    const name = `bright-byte-backup-${mac}-${stamp()}.bin`;
    saveFile(bytes, name);
    const empty = bytes.every((b) => b === 0xff);
    log(`backup saved as ${name}` + (empty ? ' (the storage was empty)' : ''), 'ok');
    setStatus('backupStatus', 'ok', `backup saved as ${name}` + (empty ? ' - the storage was empty' : ''));
    return name;
}

/* The storage must be exactly the copy taken before. If not, the copy goes back
   (onWriteBack is called first: from there on the storage may be damaged). */
async function verifyStorage(storage, copy, onWriteBack) {
    setStatus('flashStatus', 'wait', 'checking that the storage is unchanged ...');
    const expected = md5Bytes(copy);
    const actual = String(await state.loader.flashMd5sum(storage.address, storage.size)).toLowerCase();
    if (actual === expected) {
        log('storage unchanged: drawings, id and boot color are on the board (md5 ' + expected + ')', 'ok');
        return 'unchanged';
    }
    log(`storage differs after the update (md5 ${actual}, expected ${expected}) - writing the copy back`, 'warn');
    onWriteBack();
    await writeParts([{ name: 'storage (copy)', address: storage.address, bytes: copy }], 'flashStatus',
        { box: 'backupProgress', bar: 'backupBar', text: 'backupText' });
    const again = String(await state.loader.flashMd5sum(storage.address, storage.size)).toLowerCase();
    if (again !== expected) throw new Error('the storage still differs from the copy');
    log('storage put back from the copy and checked', 'ok');
    return 'restored';
}

async function flashBoard() {
    $('flashError').textContent = '';
    setBusy(true);
    state.flashed = false;
    log('> update firmware', 'me');
    let copy = null;
    let copyName = '';
    let phase = 'before';   // before: nothing written yet, firmware: writing or checking it, storage: writing the copy back
    try {
        if (state.unfit) throw new Error(state.unfit);
        // the storage is damaged and the good copy is here: a new copy would only keep the damage
        if (rescueOfThisBoard()) throw new Error('the drawings of this board were not put back yet. do that first: backup panel, "write backup to board"');
        let parts = await firmwareParts();               // download + check first: nothing touched yet
        const storage = await checkStorageStays(parts);
        if (storage) {
            parts = keepOutOfStorage(parts, storage);
            copy = await readStorage(storage, 'flashStatus');
            if ($('backupFirst').checked) copyName = saveBackupFile(copy);
        } else {
            log('the board has no storage yet (new board) - nothing to keep');
        }
        phase = 'firmware';
        await writeParts(parts, 'flashStatus');
        log('firmware written', 'ok');
        const kept = storage ? await verifyStorage(storage, copy, () => { phase = 'storage'; }) : 'new';
        state.flashed = true;
        await disconnectBoard(true);
        const note = kept === 'unchanged' ? 'drawings, id and boot color checked: unchanged'
            : kept === 'restored' ? 'drawings, id and boot color put back from the copy' : 'new board';
        setStatus('boardStatus', 'ok', 'updated - the board starts its new firmware');
        state.flashResult = ['ok', `done - ${note}. connect the next board to update it too`];
        startListen(true);
    } catch (error) {
        log('update failed: ' + errorMessage(error), 'bad');
        let advice = errorMessage(error) + '.';
        if (copy && !copyName) {
            copyName = saveBackupFile(copy);
            advice += ' the copy of the storage was saved as a backup file, just in case.';
        }
        if (phase === 'storage') {
            state.rescue = { mac: boardMac(), name: copyName, bytes: copy };
            state.restoreBytes = copy;
            state.restoreName = copyName;
            state.flashResult = ['bad', 'the firmware is written, but the drawings could not be put back'];
            advice += ` do not update again now: the storage on the board may be damaged, the good copy is ${copyName}. it is ready in the backup panel: press "write backup to board" ` +
                '(connect again first if the board does not answer). if this page was closed, choose the file there.';
        } else if (phase === 'firmware') {
            state.flashResult = ['bad', 'update failed - the storage was not written to'];
            advice += ' unplug the board, plug it in again and repeat the update. if it does not start: bootloader by hand (hold boot, press reset, let go of boot) and update again.';
        } else {
            state.flashResult = ['bad', 'not updated - nothing was written to the board'];
        }
        $('flashError').textContent = advice;
        const help = document.createElement('a');
        help.href = 'unbrick.html';
        help.textContent = ' recovery guide';
        $('flashError').append(' more help:', help);
    }
    setBusy(false);
}

async function writeParts(parts, statusId, bar) {
    bar = bar || { box: 'progressBox', bar: 'progressBar', text: 'progressText', files: 'progressFiles' };
    const total = parts.reduce((sum, p) => sum + p.bytes.length, 0);
    const before = parts.map((_, i) => parts.slice(0, i).reduce((sum, p) => sum + p.bytes.length, 0));
    $(bar.box).hidden = false;
    if (bar.files) {
        $(bar.files).innerHTML = '';
        parts.forEach((p) => {
            const li = document.createElement('li');
            li.textContent = `${p.name} @ ${hex(p.address)}`;
            $(bar.files).appendChild(li);
        });
    }
    const show = (index, fraction) => {
        const done = before[index] + fraction * parts[index].bytes.length;
        const percent = Math.min(100, Math.floor(done / total * 100));
        $(bar.bar).style.width = percent + '%';
        $(bar.text).textContent = `${percent} % - ${parts[index].name}`;
        if (bar.files) {
            Array.from($(bar.files).children).forEach((li, i) => {
                li.classList.toggle('done', i < index || (i === index && fraction >= 1));
                li.classList.toggle('active', i === index && fraction < 1);
            });
        }
        setStatus(statusId, 'wait', `writing ${parts[index].name} - ${percent} % of ${formatBytes(total)}, do not unplug`);
    };
    show(0, 0);
    await state.loader.writeFlash({
        fileArray: parts.map((p) => ({ data: bytesToBinaryString(p.bytes), address: p.address })),
        flashSize: 'keep',
        flashMode: 'keep',
        flashFreq: 'keep',
        eraseAll: false,
        compress: true,
        reportProgress: (index, written, size) => show(index, size ? written / size : 1),
        calculateMD5Hash: (image) => md5BinaryString(image),
    });
    show(parts.length - 1, 1);
}

/* ---------------- backup ---------------- */

async function downloadBackup() {
    $('backupError').textContent = '';
    setBusy(true);
    log('> download backup', 'me');
    try {
        const current = storageEntry(await readBoardTable());
        if (!current) log('the board names no storage - reading the usual place', 'warn');
        const storage = current ? { address: current.offset, size: current.size } : LAYOUT.storage;
        saveBackupFile(await readStorage(storage, 'backupStatus'));
    }
    catch (error) {
        log('backup failed: ' + errorMessage(error), 'bad');
        setStatus('backupStatus', 'bad', 'backup failed - nothing on the board changed');
        $('backupError').textContent = errorMessage(error) + '. disconnect, connect again and retry.';
    }
    setBusy(false);
}

async function restoreChanged() {
    const file = $('restoreInput').files[0];
    state.restoreBytes = state.rescue ? state.rescue.bytes : null;
    state.restoreName = state.rescue ? state.rescue.name : '';
    $('backupError').textContent = '';
    if (file) {
        // whether it fits this board is checked against its partition table before writing
        const { size } = LAYOUT.storage;
        if (file.size !== size) $('backupError').textContent = `this is not a backup from this page: it has ${formatBytes(file.size)}, a backup has exactly ${formatBytes(size)}.`;
        else {
            state.restoreBytes = new Uint8Array(await file.arrayBuffer());
            state.restoreName = file.name;
        }
    }
    updateUi();
}

async function restoreBackup() {
    const name = state.restoreName;
    if (!confirm(`write ${name} to this board? its current drawings, settings, wifi and name are replaced by those in the backup.`)) return;
    $('backupError').textContent = '';
    setBusy(true);
    log('> write backup ' + name, 'me');
    let writing = false;
    try {
        if (state.unfit) throw new Error(state.unfit);
        const current = storageEntry(await readBoardTable());
        if (!current) throw new Error('the board has no storage in its partition table - update its firmware first, then write the backup');
        if (current.size !== state.restoreBytes.length) throw new Error(`the storage of the board has ${formatBytes(current.size)}, the backup ${formatBytes(state.restoreBytes.length)} - it does not fit`);
        writing = true;
        await writeParts([{ name: 'storage', address: current.offset, bytes: state.restoreBytes }], 'backupStatus',
            { box: 'backupProgress', bar: 'backupBar', text: 'backupText' });
        const written = String(await state.loader.flashMd5sum(current.offset, current.size)).toLowerCase();
        if (written !== md5Bytes(state.restoreBytes)) throw new Error('the storage differs from the backup after writing');
        log('backup written and checked', 'ok');
        if (rescueOfThisBoard()) { state.rescue = null; state.flashResult = null; $('flashError').textContent = ''; }
        setStatus('backupStatus', 'ok', 'backup written - disconnect to start the board with it');
    } catch (error) {
        log('writing the backup failed: ' + errorMessage(error), 'bad');
        setStatus('backupStatus', 'bad', writing ? 'writing the backup failed' : 'not written - nothing on the board changed');
        $('backupError').textContent = errorMessage(error) + (writing ? '. connect again and write it once more; until then the storage may be incomplete.' : '.');
    }
    setBusy(false);
}

/* ---------------- console: listen to the running firmware ---------------- */

async function toggleListen() {
    if (state.listenWanted) await stopListen();
    else startListen(false);
}

async function openMonitorPort(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (state.listenWanted && Date.now() < deadline) {
        const candidates = [state.port];
        if (!MOCK && navigator.serial) {
            // after a restart the board can come back as a new port object
            const info = state.portInfo || {};
            (await navigator.serial.getPorts()).forEach((p) => {
                const i = p.getInfo();
                if (p !== state.port && i.usbVendorId === info.usbVendorId && i.usbProductId === info.usbProductId) candidates.push(p);
            });
        }
        for (const port of candidates) {
            try {
                await port.open({ baudRate: MONITOR_BAUD });
                state.port = port;
                return port;
            } catch (e) {
                if (port.readable) { state.port = port; return port; }   // already open
            }
        }
        await sleep(500);
    }
    return null;
}

function startListen(afterFlash) {
    if (state.listenTask || !state.port) return;
    state.listenTask = listen(afterFlash).finally(() => { state.listenTask = null; updateUi(); });
}

async function listen(afterFlash) {
    state.listenWanted = true;
    updateUi();
    log('> listening at ' + MONITOR_BAUD + ' baud', 'me');
    const found = { host: '', ip: '', ssid: '', hotspot: '' };
    let reported = false;
    const decoder = new TextDecoder();
    let pending = '';
    while (state.listenWanted) {
        const port = await openMonitorPort(afterFlash ? 30000 : 8000);
        if (!port) {
            if (state.listenWanted) log('the board does not answer on usb - plug it in again, then listen', 'warn');
            break;
        }
        if (!state.listenWanted) {   // stopped while the port was opening
            try { await port.close(); } catch (e) { /* gone */ }
            break;
        }
        state.listening = true;
        updateUi();
        try {
            state.reader = port.readable.getReader();
            for (;;) {
                const { value, done } = await state.reader.read();
                if (done) break;
                pending += decoder.decode(value, { stream: true });
                const lines = pending.split(/\r?\n/);
                pending = lines.pop();
                for (const line of lines) {
                    const clean = line.replace(/\r/g, '');
                    if (!clean.trim()) continue;
                    log(clean, /^\[(OK)\]/.test(clean) ? 'ok' : /^\[(FAIL|ERR)/.test(clean) ? 'bad' : /^\[WARN\]/.test(clean) ? 'warn' : '');
                    if (readAddress(clean, found)) { showAddress(found); reported = true; }
                }
            }
        } catch (error) {
            if (state.listenWanted) log('(usb connection dropped, the board restarts - waiting for it)', 'warn');
        }
        try { state.reader && state.reader.releaseLock(); } catch (e) { /* gone */ }
        state.reader = null;
        try { await port.close(); } catch (e) { /* gone */ }
        state.listening = false;
        updateUi();
        if (state.listenWanted) await sleep(300);
    }
    state.listening = false;
    state.listenWanted = false;
    if (afterFlash && !reported) log('(no address seen yet - press "restart board" while listening to see the start again)');
    updateUi();
}

async function stopListen() {
    state.listenWanted = false;
    try { if (state.reader) await state.reader.cancel(); } catch (e) { /* gone */ }
    if (state.listenTask) await Promise.race([state.listenTask, sleep(5000)]);   // until the port is free again
    log('> stopped listening', 'me');
    updateUi();
}

async function restartBoard() {
    if (!state.listening) return;
    log('> restart board', 'me');
    try {
        await state.port.setSignals({ dataTerminalReady: false, requestToSend: true });
        await sleep(100);
        await state.port.setSignals({ requestToSend: false });
    } catch (error) {
        log('restart over usb failed: ' + errorMessage(error) + ' - press reset on the board', 'warn');
    }
}

// the lines wifi_setup.ino prints
function readAddress(line, found) {
    let m;
    if ((m = line.match(/mDNS: http:\/\/([\w.-]+?)\.local/))) { found.host = m[1]; return true; }
    if ((m = line.match(/WiFi connected to '(.*)', IP ([\d.]+)/))) { found.ssid = m[1]; found.ip = m[2]; found.hotspot = ''; return true; }
    if ((m = line.match(/Hotspot '(.*)' \(WPA2\) on, http:\/\/([\w.-]+?)\.local or http:\/\/([\d.]+)/))) {
        found.hotspot = m[1]; found.host = m[2]; found.ip = m[3]; return true;
    }
    return false;
}

function showAddress(found) {
    const box = $('boardAddress');
    box.hidden = false;
    box.textContent = '';
    const add = (text) => box.appendChild(document.createTextNode(text));
    const link = (url) => {
        const a = document.createElement('a');
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = url.replace(/^http:\/\//, '');
        box.appendChild(a);
    };
    if (found.hotspot) {
        add(`no known wifi - the board opened its own network "${found.hotspot}" (password: matrix + the id, e.g. matrix${found.hotspot}). join it, then open `);
        link('http://' + found.ip);
        add(' and enter your wifi under settings.');
    } else if (found.ip) {
        add('running - open ');
        if (found.host) { link(`http://${found.host}.local`); add(' or '); }
        link('http://' + found.ip);
        add(found.ssid ? ` (wifi "${found.ssid}")` : '');
    } else if (found.host) {
        add('starting as ');
        link(`http://${found.host}.local`);
        add(' - waiting for wifi ...');
    }
}

/* ---------------- panels, settings ---------------- */

function setupCollapsing() {
    let collapsed = [];
    try { collapsed = JSON.parse(localStorage.getItem('flasherCollapsed') || '[]'); } catch (e) { /* none */ }
    document.querySelectorAll('.panels > .control-group').forEach((group) => {
        if (collapsed.includes(group.id)) group.classList.add('collapsed');
        // a real button in the heading, so it works with the keyboard too (its click bubbles up to the h2)
        const heading = group.querySelector('h2');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'fold';
        button.append(...heading.childNodes);
        heading.append(button);
        const showState = () => button.setAttribute('aria-expanded', String(!group.classList.contains('collapsed')));
        showState();
        heading.addEventListener('click', () => {
            group.classList.toggle('collapsed');
            showState();
            const ids = Array.from(document.querySelectorAll('.control-group.collapsed'), (g) => g.id);
            try { localStorage.setItem('flasherCollapsed', JSON.stringify(ids)); } catch (e) { /* private mode */ }
        });
        heading.title = 'Click to fold or unfold this panel (remembered in this browser)';
    });
}

function openSettings() {
    let pref = 'auto';
    try { pref = localStorage.getItem('flasherTheme') || 'auto'; } catch (e) { /* default */ }
    $('themeSelect').value = pref;
    $('settingsModal').hidden = false;
    $('themeSelect').focus();
}
function closeSettings() { $('settingsModal').hidden = true; }

function applyTheme() {
    let pref = 'auto';
    try { pref = localStorage.getItem('flasherTheme') || 'auto'; } catch (e) { /* default */ }
    const bright = pref === 'sorbet' || (pref === 'auto' && matchMedia('(prefers-color-scheme: light)').matches);
    document.documentElement.dataset.theme = bright ? 'sorbet' : 'candy';
}

function themeChanged() {
    try { localStorage.setItem('flasherTheme', $('themeSelect').value); } catch (e) { /* private mode */ }
    applyTheme();
}
matchMedia('(prefers-color-scheme: light)').addEventListener('change', applyTheme);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSettings(); });

function checkBrowser() {
    const note = $('browserNote');
    if (MOCK) {
        note.hidden = false;
        note.textContent = 'demo mode - no real board is used. open the page over https or localhost without ?mock to flash.';
        note.style.borderColor = 'var(--wait)';
        return;
    }
    if (!window.isSecureContext) {
        note.hidden = false;
        note.textContent = 'usb needs a secure page: open this site over https, or locally as http://localhost.';
    } else if (!('serial' in navigator)) {
        note.hidden = false;
        note.textContent = 'this browser cannot talk to usb serial ports. use chrome, edge or opera on a computer (firefox, safari and phones cannot).';
    }
}

if (!MOCK && navigator.serial) {
    navigator.serial.addEventListener('disconnect', (event) => {
        if (state.connected && event.target === state.port && !state.busy) {
            state.connected = false;
            closeTransport();
            setStatus('boardStatus', 'bad', 'unplugged - plug the board in again and connect');
            updateUi();
        }
    });
}

/* ---------------- mock backend (?mock or file://) ---------------- */

const MOCK_MANIFEST = {
    project: 'bright-byte',
    builds: ['en', 'de'].map((lang) => ({
        version: 'd5b0fcb', commit: 'd5b0fcb', date: '2026-11-28', lang, chip: 'ESP32-S3',
        storage: { address: 0x670000, size: 0x180000 },
        files: [
            { name: 'bootloader', address: 0x0, size: 15104 },
            { name: 'partitions', address: 0x8000, size: 3072 },
            { name: 'otadata', address: 0xe000, size: 8192 },
            { name: 'app', address: 0x10000, size: 1183744 },
        ],
    })),
};

function mockBytes(size) {
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i++) bytes[i] = (i * 31 + 7) & 0xff;
    bytes[0] = 0xe9;
    return bytes;
}

const mockFlag = (name) => new URLSearchParams(location.search).has(name);

// partitions.csv as a binary table; moved: the storage elsewhere (to see the refusal)
function mockTable(size, moved) {
    const rows = [[1, 0x02, 0x9000, 0x5000, 'nvs'], [1, 0x00, 0xe000, 0x2000, 'otadata'], [0, 0x10, 0x10000, 0x330000, 'app0'],
        [0, 0x11, 0x340000, 0x330000, 'app1'], [1, 0x82, moved ? 0x680000 : 0x670000, moved ? 0x170000 : 0x180000, 'spiffs'], [1, 0x03, 0x7f0000, 0x10000, 'coredump']];
    const bytes = new Uint8Array(size).fill(0xff);
    const view = new DataView(bytes.buffer);
    rows.forEach(([type, subtype, offset, length, label], i) => {
        const at = i * 32;
        bytes.set([0xaa, 0x50, type, subtype], at);
        view.setUint32(at + 4, offset, true);
        view.setUint32(at + 8, length, true);
        for (let c = 0; c < label.length; c++) bytes[at + 12 + c] = label.charCodeAt(c);
        bytes.fill(0, at + 12 + label.length, at + 28);
        view.setUint32(at + 28, 0, true);
    });
    return bytes;
}

class MockPort {
    getInfo() { return { usbVendorId: 0x303a, usbProductId: 0x1001 }; }
    async open() {
        if (this.readable) throw new Error('already open');
        const lines = ['', '=== BRIGHT-BYTE ===', '[OK] storage mounted', "[WiFi] trying 'atelier' ...",
            "[OK] WiFi connected to 'atelier', IP 192.168.1.42", '[OK] mDNS: http://matrix3479.local', '[OK] OTA ready', '[OK] ready'];
        const encoder = new TextEncoder();
        let timer;
        this.readable = new ReadableStream({
            start(controller) {
                let i = 0;
                timer = setInterval(() => {
                    if (i < lines.length) controller.enqueue(encoder.encode(lines[i++] + '\r\n'));
                }, 250);
            },
            cancel() { clearInterval(timer); },
        });
    }
    async close() { this.readable = null; }
    async setSignals() {}
}

const MockEsptool = {
    Transport: class { constructor(port) { this.device = port; } async disconnect() {} },
    ESPLoader: class {
        constructor(options) { this.terminal = options.terminal; }
        async main() {
            this.terminal.writeLine('esptool.js (demo)');
            this.terminal.writeLine('Serial port WebSerial VendorID 0x303a ProductID 0x1001');
            await sleep(400);
            this.terminal.writeLine('Detecting chip type... ESP32-S3');
            await sleep(300);
            this.terminal.writeLine('Uploading stub... Running stub... Stub running...');
            this.chip = { CHIP_NAME: mockFlag('c3') ? 'ESP32-C3' : 'ESP32-S3', readMac: async () => '34:85:18:a1:b2:c3' };
            return 'ESP32-S3 (QFN56) (revision v0.2)';
        }
        async getFlashSize() { return 8192; }
        async eraseFlash() { await sleep(1500); }
        /* the pretend flash stays the same over reconnects. ?mock&...
             moved    the storage of the board is elsewhere (update refused)
             notable  no partition table (update stopped half way)
             damage   the storage changes during the update (the copy is written back)
             stuck    as damage, and the first write back fails
             badread  the first copy of the storage arrives damaged
             c3       another chip */
        flash() {
            if (!MockEsptool.flash) {
                const flash = new Uint8Array(8 * 1048576).fill(0xff);
                if (!mockFlag('notable')) flash.set(mockTable(0xc00, mockFlag('moved')), 0x8000);
                flash.set(mockBytes(LAYOUT.storage.size), LAYOUT.storage.address);
                flash.set(new TextEncoder().encode('{"name":"matrix3479","bootColor":"blue"}'), LAYOUT.storage.address + 4096);
                MockEsptool.flash = flash;
            }
            return MockEsptool.flash;
        }
        async readFlash(address, size, callback) {
            for (let got = 0; got < size; got += 65536) { await sleep(25); if (callback) callback(null, got, size); }
            const bytes = this.flash().slice(address, address + size);
            if (size > 0x10000 && mockFlag('badread') && !MockEsptool.misread) { MockEsptool.misread = true; bytes[5000] ^= 1; }
            return bytes;
        }
        async flashMd5sum(address, size) { return md5Bytes(this.flash().subarray(address, address + size)); }
        async writeFlash(options) {
            for (let i = 0; i < options.fileArray.length; i++) {
                const { data, address } = options.fileArray[i];
                const size = data.length;
                if (address === LAYOUT.storage.address && mockFlag('stuck') && !MockEsptool.stuck) {
                    MockEsptool.stuck = true;
                    throw new Error('the board stopped answering (demo)');
                }
                for (let at = 0; at < size; at++) this.flash()[address + at] = data.charCodeAt(at);
                if (address === LAYOUT.app.address && (mockFlag('damage') || mockFlag('stuck'))) this.flash()[LAYOUT.storage.address + 9] ^= 1;
                this.terminal.writeLine(`Writing at ${hex(options.fileArray[i].address)}... (${size} bytes)`);
                for (let done = 0; done <= size; done += Math.max(4096, size / 40)) {
                    await sleep(30);
                    options.reportProgress(i, Math.min(done, size), size);
                }
                options.calculateMD5Hash(options.fileArray[i].data);
                this.terminal.writeLine('Hash of data verified.');
            }
        }
        async after() { this.terminal.writeLine('Hard resetting via RTS pin...'); }
    },
};

/* ---------------- start ---------------- */

checkBrowser();
setupCollapsing();
loadManifest();
updateUi();
if (MOCK) log('demo mode: connect, update and backup run against a pretend board', 'warn');
