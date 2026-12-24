/*
 * MD5 of a Uint8Array, as lowercase hex. esptool-js compares it with the MD5
 * the board computes over what it wrote, so a flash that went wrong is noticed.
 * (Not used for security, only as a transfer check, like esptool itself.)
 */
(function () {
    const S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
               5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
               4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
               6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
    const K = new Uint32Array(64);
    for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;

    function md5Bytes(bytes) {
        const length = bytes.length;
        const padded = new Uint8Array(((length + 8) >> 6 << 6) + 64);
        padded.set(bytes);
        padded[length] = 0x80;
        const view = new DataView(padded.buffer);
        view.setUint32(padded.length - 8, (length * 8) >>> 0, true);
        view.setUint32(padded.length - 4, Math.floor(length / 0x20000000), true);

        let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
        const M = new Uint32Array(16);
        for (let offset = 0; offset < padded.length; offset += 64) {
            for (let i = 0; i < 16; i++) M[i] = view.getUint32(offset + i * 4, true);
            let a = a0, b = b0, c = c0, d = d0;
            for (let i = 0; i < 64; i++) {
                let f, g;
                if (i < 16) { f = (b & c) | (~b & d); g = i; }
                else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
                else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
                else { f = c ^ (b | ~d); g = (7 * i) & 15; }
                const sum = (a + f + K[i] + M[g]) | 0;
                a = d; d = c; c = b;
                b = (b + ((sum << S[i]) | (sum >>> (32 - S[i])))) | 0;
            }
            a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
        }
        const out = new DataView(new ArrayBuffer(16));
        [a0, b0, c0, d0].forEach((word, i) => out.setUint32(i * 4, word >>> 0, true));
        let hex = '';
        for (let i = 0; i < 16; i++) hex += out.getUint8(i).toString(16).padStart(2, '0');
        return hex;
    }

    // esptool-js hands over the image as a binary string (one char per byte)
    function md5BinaryString(text) {
        const bytes = new Uint8Array(text.length);
        for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
        return md5Bytes(bytes);
    }

    window.md5Bytes = md5Bytes;
    window.md5BinaryString = md5BinaryString;
})();
