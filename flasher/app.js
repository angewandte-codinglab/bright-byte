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
 * An update writes bootloader, partition table, otadata and app0, so the
 * storage stays. Without hardware: open the page with ?mock (or from file://).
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
    flashKb: 0,
    busy: false,
    manifest: null,
    build: null,
    fileBytes: null,
    restoreBytes: null,
    flashed: false,
    listening: false,
    listenWanted: false,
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
    $('btnFlash').disabled = busy || !state.connected || !firmwareReady();
    $('btnBackup').disabled = busy || !state.connected;
    $('btnRestore').disabled = busy || !state.connected || !state.restoreBytes;
    $('btnListen').disabled = busy || state.connected || !state.port;
    $('btnListen').textContent = state.listenWanted ? 'stop listening' : 'listen';
    $('btnRestart').disabled = busy || !state.listening;
    $('buildSelect').disabled = busy;
    document.querySelectorAll('input[name=source], input[name=mode], #fileInput, #fileKind, #restoreInput, #backupFirst')
        .forEach((el) => { el.disabled = busy; });

    if (!busy) {
        if (!state.connected) setStatus('flashStatus', '', state.flashed ? 'done - connect the next board to update it too' : 'connect a board and choose a firmware');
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
    const mode = document.querySelector('input[name=mode]:checked').value;
    const what = source === 'release'
        ? `${state.build.version} (${LANG_NAMES[state.build.lang] || state.build.lang})`
        : $('fileInput').files[0].name;
    return (mode === 'fresh' ? 'erase, then write ' : 'write ') + what;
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
    if (state.listenWanted) await stopListen();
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
    setBusy(true);
    setStatus('boardStatus', 'wait', 'connecting - putting the board into its bootloader ...');
    log('> connect', 'me');
    try {
        const { ESPLoader, Transport } = await esptool();
        state.transport = new Transport(port, true);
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
        if (state.chip !== 'ESP32-S3') problems.push(`this is an ${state.chip.toLowerCase()}, the release firmware is for the esp32-s3 only`);
        if (state.flashKb && state.flashKb < 8192) problems.push(`only ${state.flashKb / 1024} mb flash, bright-byte needs 8 mb`);
        if (problems.length) setStatus('boardStatus', 'wait', 'connected, but ' + problems.join('; '));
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
        const bytes = MOCK && !file.path ? mockBytes(file.size) : await fetchBytes(file.path);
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

function modeChanged() { updateUi(); }

function storageLayout() {
    return (state.build && state.build.storage) || LAYOUT.storage;
}

async function flashBoard() {
    $('flashError').textContent = '';
    const fresh = document.querySelector('input[name=mode]:checked').value === 'fresh';
    if (fresh && !confirm('erase the whole flash of this board? its drawings, settings, wifi and name are deleted' +
        ($('backupFirst').checked ? ' (a backup is downloaded first).' : ' - and no backup is made.'))) return;

    setBusy(true);
    state.flashed = false;
    log('> update firmware', 'me');
    try {
        if ($('backupFirst').checked) await backupToFile('flashStatus');
        const parts = await firmwareParts();
        if (fresh) {
            setStatus('flashStatus', 'wait', 'erasing the whole flash - about 20 s ...');
            await state.loader.eraseFlash();
            log('flash erased', 'ok');
        }
        await writeParts(parts, 'flashStatus');
        state.flashed = true;
        setStatus('flashStatus', 'ok', 'done - the firmware is written and checked. the board restarts ...');
        log('firmware written', 'ok');
        await disconnectBoard(true);
        setStatus('boardStatus', 'ok', 'updated - the board starts its new firmware');
        setStatus('flashStatus', 'ok', 'done - listening for the board\'s address below');
        startListen(true);
    } catch (error) {
        log('update failed: ' + errorMessage(error), 'bad');
        setStatus('flashStatus', 'bad', 'update failed - nothing is lost, the storage was not touched' + (fresh ? ' unless it was erased' : ''));
        $('flashError').textContent = errorMessage(error) + '. unplug the board, plug it in again and repeat the update. if it does not start: bootloader by hand (hold boot, press reset, let go of boot) and update again.';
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

async function backupToFile(statusId) {
    const { address, size } = storageLayout();
    $('backupProgress').hidden = false;
    const report = (got) => {
        const percent = Math.floor(got / size * 100);
        $('backupBar').style.width = percent + '%';
        $('backupText').textContent = `${percent} % - ${formatBytes(got)} of ${formatBytes(size)}`;
        setStatus(statusId, 'wait', `reading the storage for the backup - ${percent} % ...`);
    };
    report(0);
    log(`reading storage ${hex(address)} (${formatBytes(size)})`);
    const bytes = await state.loader.readFlash(address, size, (packet, got) => report(got));
    report(size);
    const mac = ($('factMac').textContent || 'board').replace(/:/g, '');
    const name = `bright-byte-backup-${mac}-${stamp()}.bin`;
    saveFile(bytes, name);
    const empty = bytes.every((b) => b === 0xff);
    log(`backup saved as ${name}` + (empty ? ' (the storage was empty)' : ''), 'ok');
    setStatus('backupStatus', 'ok', `backup saved as ${name}` + (empty ? ' - the storage was empty' : ''));
    return bytes;
}

async function downloadBackup() {
    $('backupError').textContent = '';
    setBusy(true);
    log('> download backup', 'me');
    try { await backupToFile('backupStatus'); }
    catch (error) {
        log('backup failed: ' + errorMessage(error), 'bad');
        setStatus('backupStatus', 'bad', 'backup failed - nothing on the board changed');
        $('backupError').textContent = errorMessage(error) + '. disconnect, connect again and retry.';
    }
    setBusy(false);
}

async function restoreChanged() {
    const file = $('restoreInput').files[0];
    state.restoreBytes = null;
    $('backupError').textContent = '';
    if (file) {
        const { size } = storageLayout();
        if (file.size !== size) $('backupError').textContent = `this is not a backup from this page: it has ${formatBytes(file.size)}, a backup has exactly ${formatBytes(size)}.`;
        else state.restoreBytes = new Uint8Array(await file.arrayBuffer());
    }
    updateUi();
}

async function restoreBackup() {
    const name = $('restoreInput').files[0].name;
    if (!confirm(`write ${name} to this board? its current drawings, settings, wifi and name are replaced by those in the backup.`)) return;
    $('backupError').textContent = '';
    setBusy(true);
    log('> write backup ' + name, 'me');
    try {
        const { address } = storageLayout();
        await writeParts([{ name: 'storage', address, bytes: state.restoreBytes }], 'backupStatus',
            { box: 'backupProgress', bar: 'backupBar', text: 'backupText' });
        log('backup written', 'ok');
        setStatus('backupStatus', 'ok', 'backup written - disconnect to start the board with it');
    } catch (error) {
        log('writing the backup failed: ' + errorMessage(error), 'bad');
        setStatus('backupStatus', 'bad', 'writing the backup failed');
        $('backupError').textContent = errorMessage(error) + '. connect again and write it once more; until then the storage may be incomplete.';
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

async function startListen(afterFlash) {
    if (state.listenWanted || !state.port) return;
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
    for (let i = 0; i < 20 && state.listening; i++) await sleep(50);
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
        group.querySelector('h2').addEventListener('click', () => {
            group.classList.toggle('collapsed');
            const ids = Array.from(document.querySelectorAll('.control-group.collapsed'), (g) => g.id);
            try { localStorage.setItem('flasherCollapsed', JSON.stringify(ids)); } catch (e) { /* private mode */ }
        });
        group.querySelector('h2').title = 'Click to fold or unfold this panel (remembered in this browser)';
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
            this.chip = { CHIP_NAME: 'ESP32-S3', readMac: async () => '34:85:18:a1:b2:c3' };
            return 'ESP32-S3 (QFN56) (revision v0.2)';
        }
        async getFlashSize() { return 8192; }
        async eraseFlash() { await sleep(1500); }
        async readFlash(address, size, callback) {
            for (let got = 0; got < size; got += 65536) { await sleep(25); callback(null, got, size); }
            return new Uint8Array(size).fill(0xff);
        }
        async writeFlash(options) {
            for (let i = 0; i < options.fileArray.length; i++) {
                const size = options.fileArray[i].data.length;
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
