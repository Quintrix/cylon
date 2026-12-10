#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// --- Exact server definitions (must match qandyland.js) ---
const QANDY_UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const QANDY_LOWER = 'abcdefghijklmnopqrstuvwxyz';
const QANDY_SYM   = "0123456789_,-+=;'()[]@%{}^";
const QANDY_SYM_ESC = QANDY_SYM.replace(/[\\\]^-]/g, '\\$&');
const LOWER_AND_SYM = QANDY_LOWER + QANDY_SYM;

const HALVES = [
  { id: 'l1', group: 'lower', label: 'a-m', chars: QANDY_LOWER.slice(0, 13) },
  { id: 'l2', group: 'lower', label: 'n-z', chars: QANDY_LOWER.slice(13, 26) },
  { id: 's1', group: 'sym',   label: '0--', chars: QANDY_SYM.slice(0, 13) },
  { id: 's2', group: 'sym',   label: '+-^', chars: QANDY_SYM.slice(13, 26) }
];

// --- CLI Options ---
const args = process.argv.slice(2);
function getArg(name, fallback) {
  const prefix = `--${name}=`;
  const found = args.find(a => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}
const ROOT_DIR = path.resolve(getArg('root', __dirname));
const OUT_DIR  = path.join(ROOT_DIR, 'q');
const ROWS_TILE_ITEM = Math.max(1, parseInt(getArg('rows', '5'), 10) || 5);
const ROWS_CHAR      = Math.max(1, parseInt(getArg('crows', '3'), 10) || 3);
const FORCE_ALL_C    = args.includes('--all-c');

// --- Layout & Colors ---
const HEADER_W = 20;
const HEADER_H = 20;
const GAP = 1;

const COL_BG       = [14, 16, 20, 255];
const COL_HEADER   = [28, 34, 46, 255];
const COL_BORDER   = [54, 64, 84, 255];
const COL_GRID     = [38, 44, 56, 255];
const COL_CELL_A   = [22, 26, 33, 255];
const COL_CELL_B   = [18, 21, 27, 255];
const COL_EMPTY_A  = [15, 17, 22, 255];
const COL_EMPTY_B  = [13, 15, 19, 255];
const COL_DOT      = [40, 46, 58, 255];
const COL_TEXT     = [230, 238, 248, 255];
const COL_TEXT_ACC = [80, 235, 140, 255];
const COL_ERR      = [220, 60, 60, 255];

// ============================================================================
// Pure Node PNG Decoder & Encoder (zero dependencies)
// ============================================================================

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const rowOut = y * (1 + stride);
    const rowIn = y * stride;
    raw[rowOut] = 0; // Filter: None
    rgba.copy ? rgba.copy(raw, rowOut + 1, rowIn, rowIn + stride)
              : Buffer.from(rgba.buffer, rgba.byteOffset + rowIn, stride).copy(raw, rowOut + 1);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilterPass(data, offset, w, h, channels, bitDepth) {
  const bpp = Math.max(1, Math.ceil((channels * bitDepth) / 8));
  const rowBytes = Math.ceil((w * channels * bitDepth) / 8);
  const out = Buffer.alloc(h * rowBytes);
  let inPos = offset;

  for (let y = 0; y < h; y++) {
    const filter = data[inPos++];
    const rowStart = y * rowBytes;
    const prevStart = (y - 1) * rowBytes;

    for (let i = 0; i < rowBytes; i++) {
      const x = data[inPos++];
      const a = i >= bpp ? out[rowStart + i - bpp] : 0;
      const b = y > 0 ? out[prevStart + i] : 0;
      const c = (y > 0 && i >= bpp) ? out[prevStart + i - bpp] : 0;

      let val;
      if (filter === 0) val = x;
      else if (filter === 1) val = x + a;
      else if (filter === 2) val = x + b;
      else if (filter === 3) val = x + ((a + b) >> 1);
      else if (filter === 4) val = x + paethPredictor(a, b, c);
      else throw new Error(`Unsupported PNG filter: ${filter}`);

      out[rowStart + i] = val & 0xff;
    }
  }
  return { raw: out, nextOffset: inPos, rowBytes };
}

function readSample(rawRow, pxIndex, chIndex, channels, bitDepth) {
  const sampleIndex = pxIndex * channels + chIndex;
  if (bitDepth === 8) return rawRow[sampleIndex];
  if (bitDepth === 16) return rawRow[sampleIndex * 2];
  const samplesPerByte = 8 / bitDepth;
  const byteVal = rawRow[Math.floor(sampleIndex / samplesPerByte)];
  const shift = (samplesPerByte - 1 - (sampleIndex % samplesPerByte)) * bitDepth;
  const mask = (1 << bitDepth) - 1;
  return (byteVal >> shift) & mask;
}

function decodePassToRGBA(raw, rowBytes, passW, passH, ihdr, palette, trns, dstRgba, mapX, mapY) {
  const { width, bitDepth, colorType } = ihdr;
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : 4;
  const maxSample = bitDepth < 8 ? ((1 << bitDepth) - 1) : 255;

  let trnsGray = -1;
  let trnsRgb = null;
  if (trns) {
    if (colorType === 0 && trns.length >= 2) {
      trnsGray = bitDepth === 16 ? trns[0] : (trns.readUInt16BE(0) & maxSample);
    } else if (colorType === 2 && trns.length >= 6) {
      trnsRgb = bitDepth === 16
        ? [trns[0], trns[2], trns[4]]
        : [trns.readUInt16BE(0) & maxSample, trns.readUInt16BE(2) & maxSample, trns.readUInt16BE(4) & maxSample];
    }
  }

  for (let py = 0; py < passH; py++) {
    const rawRow = raw.subarray(py * rowBytes, (py + 1) * rowBytes);
    const dy = mapY(py);
    for (let px = 0; px < passW; px++) {
      const dx = mapX(px);
      const outIdx = (dy * width + dx) * 4;
      let r = 0, g = 0, b = 0, a = 255;

      if (colorType === 0) {
        const s = readSample(rawRow, px, 0, 1, bitDepth);
        const v = bitDepth < 8 ? Math.round((s * 255) / maxSample) : s;
        r = g = b = v;
        if (trnsGray !== -1 && s === trnsGray) a = 0;
      } else if (colorType === 2) {
        const sr = readSample(rawRow, px, 0, 3, bitDepth);
        const sg = readSample(rawRow, px, 1, 3, bitDepth);
        const sb = readSample(rawRow, px, 2, 3, bitDepth);
        r = sr; g = sg; b = sb;
        if (trnsRgb && sr === trnsRgb[0] && sg === trnsRgb[1] && sb === trnsRgb[2]) a = 0;
      } else if (colorType === 3) {
        const idx = readSample(rawRow, px, 0, 1, bitDepth);
        if (palette && idx * 3 + 2 < palette.length) {
          r = palette[idx * 3];
          g = palette[idx * 3 + 1];
          b = palette[idx * 3 + 2];
        }
        if (trns && idx < trns.length) a = trns[idx];
      } else if (colorType === 4) {
        r = g = b = readSample(rawRow, px, 0, 2, bitDepth);
        a = readSample(rawRow, px, 1, 2, bitDepth);
      } else if (colorType === 6) {
        r = readSample(rawRow, px, 0, 4, bitDepth);
        g = readSample(rawRow, px, 1, 4, bitDepth);
        b = readSample(rawRow, px, 2, 4, bitDepth);
        a = readSample(rawRow, px, 3, 4, bitDepth);
      }

      dstRgba[outIdx] = r;
      dstRgba[outIdx + 1] = g;
      dstRgba[outIdx + 2] = b;
      dstRgba[outIdx + 3] = a;
    }
  }
}

function decodePNG(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) {
    throw new Error('Not a valid PNG');
  }

  let pos = 8;
  let ihdr = null;
  let palette = null;
  let trns = null;
  const idatChunks = [];

  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;

    if (type === 'IHDR') {
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        bitDepth: data[8],
        colorType: data[9],
        compression: data[10],
        filter: data[11],
        interlace: data[12]
      };
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (!ihdr) throw new Error('Missing IHDR');
  const channels = ihdr.colorType === 0 ? 1 : ihdr.colorType === 2 ? 3 : ihdr.colorType === 3 ? 1 : ihdr.colorType === 4 ? 2 : 4;
  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const rgba = new Uint8Array(ihdr.width * ihdr.height * 4);

  if (ihdr.interlace === 0) {
    const { raw, rowBytes } = unfilterPass(inflated, 0, ihdr.width, ihdr.height, channels, ihdr.bitDepth);
    decodePassToRGBA(raw, rowBytes, ihdr.width, ihdr.height, ihdr, palette, trns, rgba, x => x, y => y);
  } else if (ihdr.interlace === 1) {
    const startRow = [0, 0, 4, 0, 2, 0, 1];
    const startCol = [0, 4, 0, 2, 0, 1, 0];
    const incRow   = [8, 8, 8, 4, 4, 2, 2];
    const incCol   = [8, 8, 4, 4, 2, 2, 1];
    let offset = 0;

    for (let p = 0; p < 7; p++) {
      const pw = Math.ceil((ihdr.width - startCol[p]) / incCol[p]);
      const ph = Math.ceil((ihdr.height - startRow[p]) / incRow[p]);
      if (pw <= 0 || ph <= 0) continue;
      const res = unfilterPass(inflated, offset, pw, ph, channels, ihdr.bitDepth);
      offset = res.nextOffset;
      decodePassToRGBA(
        res.raw, res.rowBytes, pw, ph, ihdr, palette, trns, rgba,
        x => startCol[p] + x * incCol[p],
        y => startRow[p] + y * incRow[p]
      );
    }
  } else {
    throw new Error(`Unsupported interlace: ${ihdr.interlace}`);
  }

  return { width: ihdr.width, height: ihdr.height, data: rgba };
}

// ============================================================================
// Crisp 5x7 Pixel Bitmap Font (covers QANDY_UPPER, QANDY_LOWER, QANDY_SYM)
// ============================================================================

const FONT_5X7 = {
  'A': ['..#..','.#.#.','#...#','#####','#...#','#...#','#...#'],
  'B': ['####.','#...#','#...#','####.','#...#','#...#','####.'],
  'C': ['.####','#....','#....','#....','#....','#....','.####'],
  'D': ['####.','#...#','#...#','#...#','#...#','#...#','####.'],
  'E': ['#####','#....','#....','####.','#....','#....','#####'],
  'F': ['#####','#....','#....','####.','#....','#....','#....'],
  'G': ['.####','#....','#....','#..##','#...#','#...#','.####'],
  'H': ['#...#','#...#','#...#','#####','#...#','#...#','#...#'],
  'I': ['.###.','..#..','..#..','..#..','..#..','..#..','.###.'],
  'J': ['..###','...#.','...#.','...#.','#..#.','#..#.','.##..'],
  'K': ['#...#','#..#.','#.#..','##...','#.#..','#..#.','#...#'],
  'L': ['#....','#....','#....','#....','#....','#....','#####'],
  'M': ['#...#','##.##','#.#.#','#.#.#','#...#','#...#','#...#'],
  'N': ['#...#','##..#','#.#.#','#..##','#...#','#...#','#...#'],
  'O': ['.###.','#...#','#...#','#...#','#...#','#...#','.###.'],
  'P': ['####.','#...#','#...#','####.','#....','#....','#....'],
  'Q': ['.###.','#...#','#...#','#...#','#.#.#','#..#.','.##.#'],
  'R': ['####.','#...#','#...#','####.','#.#..','#..#.','#...#'],
  'S': ['.####','#....','#....','.###.','....#','....#','####.'],
  'T': ['#####','..#..','..#..','..#..','..#..','..#..','..#..'],
  'U': ['#...#','#...#','#...#','#...#','#...#','#...#','.###.'],
  'V': ['#...#','#...#','#...#','#...#','#...#','.#.#.','..#..'],
  'W': ['#...#','#...#','#...#','#.#.#','#.#.#','##.##','#...#'],
  'X': ['#...#','#...#','.#.#.','..#..','.#.#.','#...#','#...#'],
  'Y': ['#...#','#...#','.#.#.','..#..','..#..','..#..','..#..'],
  'Z': ['#####','....#','...#.','..#..','.#...','#....','#####'],

  'a': ['.....','.....','.###.','....#','.####','#...#','.####'],
  'b': ['#....','#....','####.','#...#','#...#','#...#','####.'],
  'c': ['.....','.....','.####','#....','#....','#....','.####'],
  'd': ['....#','....#','.####','#...#','#...#','#...#','.####'],
  'e': ['.....','.....','.###.','#...#','#####','#....','.####'],
  'f': ['..##.','.#..#','.#...','###..','.#...','.#...','.#...'],
  'g': ['.....','.####','#...#','#...#','.####','....#','.###.'],
  'h': ['#....','#....','####.','#...#','#...#','#...#','#...#'],
  'i': ['..#..','.....','.##..','..#..','..#..','..#..','.###.'],
  'j': ['...#.','.....','..##.','...#.','...#.','#..#.','.##..'],
  'k': ['#....','#....','#..#.','#.#..','##...','#.#..','#..#.'],
  'l': ['.##..','..#..','..#..','..#..','..#..','..#..','.###.'],
  'm': ['.....','.....','##.#.','#.#.#','#.#.#','#...#','#...#'],
  'n': ['.....','.....','####.','#...#','#...#','#...#','#...#'],
  'o': ['.....','.....','.###.','#...#','#...#','#...#','.###.'],
  'p': ['.....','####.','#...#','#...#','####.','#....','#....'],
  'q': ['.....','.####','#...#','#...#','.####','....#','....#'],
  'r': ['.....','.....','#.###','##...','#....','#....','#....'],
  's': ['.....','.....','.####','#....','.###.','....#','####.'],
  't': ['.#...','.#...','###..','.#...','.#...','.#..#','..##.'],
  'u': ['.....','.....','#...#','#...#','#...#','#..##','.##.#'],
  'v': ['.....','.....','#...#','#...#','#...#','.#.#.','..#..'],
  'w': ['.....','.....','#...#','#...#','#.#.#','#.#.#','.#.#.'],
  'x': ['.....','.....','#...#','.#.#.','..#..','.#.#.','#...#'],
  'y': ['.....','#...#','#...#','.#.#.','..#..','.#...','#....'],
  'z': ['.....','.....','#####','...#.','..#..','.#...','#####'],

  '0': ['.###.','#..##','#.#.#','#.#.#','##..#','#...#','.###.'],
  '1': ['..#..','.##..','..#..','..#..','..#..','..#..','.###.'],
  '2': ['.###.','#...#','....#','..##.','.#...','#....','#####'],
  '3': ['####.','....#','....#','.###.','....#','....#','####.'],
  '4': ['#...#','#...#','#...#','#####','....#','....#','....#'],
  '5': ['#####','#....','####.','....#','....#','#...#','.###.'],
  '6': ['.###.','#....','#....','####.','#...#','#...#','.###.'],
  '7': ['#####','....#','...#.','..#..','.#...','.#...','.#...'],
  '8': ['.###.','#...#','#...#','.###.','#...#','#...#','.###.'],
  '9': ['.###.','#...#','#...#','.####','....#','....#','.###.'],

  '_': ['.....','.....','.....','.....','.....','.....','#####'],
  ',': ['.....','.....','.....','.....','..##.','..##.','.#...'],
  '-': ['.....','.....','.....','#####','.....','.....','.....'],
  '+': ['.....','..#..','..#..','#####','..#..','..#..','.....'],
  '=': ['.....','.....','#####','.....','#####','.....','.....'],
  ';': ['.....','..##.','..##.','.....','..##.','..##.','.#...'],
  "'": ['..#..','..#..','.#...','.....','.....','.....','.....'],
  '(': ['...#.','..#..','.#...','.#...','.#...','..#..','...#.'],
  ')': ['.#...','..#..','...#.','...#.','...#.','..#..','.#...'],
  '[': ['.###.','.#...','.#...','.#...','.#...','.#...','.###.'],
  ']': ['.###.','...#.','...#.','...#.','...#.','...#.','.###.'],
  '@': ['.###.','#...#','#.###','#.#.#','#.###','#....','.###.'],
  '%': ['##..#','##.#.','..#..','..#..','..#..','.#.##','#..##'],
  '{': ['..##.','.#...','.#...','#....','.#...','.#...','..##.'],
  '}': ['.##..','...#.','...#.','....#','...#.','...#.','.##..'],
  '^': ['..#..','.#.#.','#...#','.....','.....','.....','.....']
};

// ============================================================================
// Canvas Drawing Helpers
// ============================================================================

function createCanvas(width, height, bgColor) {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = bgColor[0];
    data[i + 1] = bgColor[1];
    data[i + 2] = bgColor[2];
    data[i + 3] = bgColor[3];
  }
  return { width, height, data };
}

function fillRect(canvas, x, y, w, h, color) {
  const x0 = Math.max(0, x);
  const y0 = Math.max(0, y);
  const x1 = Math.min(canvas.width, x + w);
  const y1 = Math.min(canvas.height, y + h);
  for (let py = y0; py < y1; py++) {
    let idx = (py * canvas.width + x0) * 4;
    for (let px = x0; px < x1; px++) {
      canvas.data[idx] = color[0];
      canvas.data[idx + 1] = color[1];
      canvas.data[idx + 2] = color[2];
      canvas.data[idx + 3] = color[3];
      idx += 4;
    }
  }
}

function blendPixel(canvas, x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height || a === 0) return;
  const idx = (y * canvas.width + x) * 4;
  if (a === 255) {
    canvas.data[idx] = r;
    canvas.data[idx + 1] = g;
    canvas.data[idx + 2] = b;
    canvas.data[idx + 3] = 255;
    return;
  }
  const sa = a / 255;
  const inv = 1 - sa;
  canvas.data[idx]     = Math.round(r * sa + canvas.data[idx] * inv);
  canvas.data[idx + 1] = Math.round(g * sa + canvas.data[idx + 1] * inv);
  canvas.data[idx + 2] = Math.round(b * sa + canvas.data[idx + 2] * inv);
  canvas.data[idx + 3] = 255;
}

function drawGlyph(canvas, ch, x, y, scale, color) {
  const glyph = FONT_5X7[ch];
  if (!glyph) return;
  for (let gy = 0; gy < 7; gy++) {
    const row = glyph[gy];
    for (let gx = 0; gx < 5; gx++) {
      if (row[gx] === '#') {
        fillRect(canvas, x + gx * scale, y + gy * scale, scale, scale, color);
      }
    }
  }
}

function drawTextCentered(canvas, text, boxX, boxY, boxW, boxH, scale, color) {
  const charW = 5 * scale;
  const spacing = scale;
  const totalW = text.length * charW + Math.max(0, text.length - 1) * spacing;
  const totalH = 7 * scale;
  const startX = boxX + Math.floor((boxW - totalW) / 2);
  const startY = boxY + Math.floor((boxH - totalH) / 2);
  for (let i = 0; i < text.length; i++) {
    drawGlyph(canvas, text[i], startX + i * (charW + spacing), startY, scale, color);
  }
}

function blitSpriteFit(canvas, sprite, boxX, boxY, boxW, boxH) {
  const sw = sprite.width;
  const sh = sprite.height;
  if (sw <= 0 || sh <= 0) return;

  const scale = Math.min(1, boxW / sw, boxH / sh);
  const dstW = Math.max(1, Math.round(sw * scale));
  const dstH = Math.max(1, Math.round(sh * scale));
  const ox = boxX + Math.floor((boxW - dstW) / 2);
  const oy = boxY + Math.floor((boxH - dstH) / 2);

  for (let dy = 0; dy < dstH; dy++) {
    const sy = Math.min(sh - 1, Math.floor((dy * sh) / dstH));
    for (let dx = 0; dx < dstW; dx++) {
      const sx = Math.min(sw - 1, Math.floor((dx * sw) / dstW));
      const si = (sy * sw + sx) * 4;
      blendPixel(
        canvas,
        ox + dx,
        oy + dy,
        sprite.data[si],
        sprite.data[si + 1],
        sprite.data[si + 2],
        sprite.data[si + 3]
      );
    }
  }
}

// ============================================================================
// Category Sheet Builder
// ============================================================================

function findExistingFilesMap(dirPath) {
  const map = new Map();
  if (!fs.existsSync(dirPath)) return map;
  for (const name of fs.readdirSync(dirPath)) {
    if (name.toLowerCase().endsWith('.png')) {
      const code = name.slice(0, -4);
      map.set(code, path.join(dirPath, name));
    }
  }
  return map;
}

function generateCategorySheets(catConfig, filesMap, spriteCache) {
  const { key, cellW, cellH, rowsPerSheet, halves } = catConfig;
  const cols = 13;
  const strideX = cellW + GAP;
  const strideY = cellH + GAP;
  const width = HEADER_W + GAP + cols * strideX;
  const height = HEADER_H + GAP + rowsPerSheet * strideY;

  const sheets = [];
  const allRows = QANDY_UPPER.split('');

  for (const half of halves) {
    for (let startRow = 0; startRow < allRows.length; startRow += rowsPerSheet) {
      const chunkRows = allRows.slice(startRow, startRow + rowsPerSheet);
      const pageIdx = Math.floor(startRow / rowsPerSheet);
      const rowRange = chunkRows.length > 1
        ? `${chunkRows[0]}-${chunkRows[chunkRows.length - 1]}`
        : chunkRows[0];

      const canvas = createCanvas(width, height, COL_BG);

      // Header backgrounds
      fillRect(canvas, 0, 0, width, HEADER_H, COL_HEADER);
      fillRect(canvas, 0, 0, HEADER_W, height, COL_HEADER);

      // Header separator lines
      fillRect(canvas, 0, HEADER_H, width, GAP, COL_BORDER);
      fillRect(canvas, HEADER_W, 0, GAP, height, COL_BORDER);

      // Corner badge (category + set short code)
      drawTextCentered(canvas, key.toUpperCase(), 0, 0, HEADER_W, HEADER_H, 2, COL_TEXT_ACC);

      // Column headers (13 symbols)
      for (let c = 0; c < cols; c++) {
        const ch = half.chars[c];
        const cellX = HEADER_W + GAP + c * strideX;
        drawTextCentered(canvas, ch, cellX, 0, cellW, HEADER_H, 2, COL_TEXT);
        // Vertical grid line
        fillRect(canvas, cellX + cellW, 0, GAP, HEADER_H, COL_GRID);
      }

      let populated = 0;

      // Rows (all rows in chunk rendered; empty registers remain blank)
      for (let r = 0; r < chunkRows.length; r++) {
        const rowLetter = chunkRows[r];
        const cellY = HEADER_H + GAP + r * strideY;

        // Left row letter header
        drawTextCentered(canvas, rowLetter, 0, cellY, HEADER_W, cellH, 2, COL_TEXT);
        fillRect(canvas, 0, cellY + cellH, HEADER_W, GAP, COL_GRID);

        for (let c = 0; c < cols; c++) {
          const code = rowLetter + half.chars[c];
          const cellX = HEADER_W + GAP + c * strideX;
          const filePath = filesMap.get(code);
          const odd = (r + c) % 2 === 1;

          if (filePath) {
            fillRect(canvas, cellX, cellY, cellW, cellH, odd ? COL_CELL_B : COL_CELL_A);
            let sprite = spriteCache.get(filePath);
            if (!sprite) {
              try {
                sprite = { ok: true, img: decodePNG(fs.readFileSync(filePath)) };
              } catch (err) {
                sprite = { ok: false, error: err.message };
                console.warn(`  [warn] Failed to decode ${filePath}: ${err.message}`);
              }
              spriteCache.set(filePath, sprite);
            }
            if (sprite.ok) {
              blitSpriteFit(canvas, sprite.img, cellX, cellY, cellW, cellH);
              populated++;
            } else {
              drawTextCentered(canvas, 'X', cellX, cellY, cellW, cellH, 2, COL_ERR);
            }
          } else {
            fillRect(canvas, cellX, cellY, cellW, cellH, odd ? COL_EMPTY_B : COL_EMPTY_A);
            // Subtle center pixel dot marking an open register
            fillRect(canvas, cellX + Math.floor(cellW / 2) - 1, cellY + Math.floor(cellH / 2) - 1, 2, 2, COL_DOT);
          }

          // Cell grid lines
          fillRect(canvas, cellX + cellW, cellY, GAP, cellH + GAP, COL_GRID);
          fillRect(canvas, cellX, cellY + cellH, cellW, GAP, COL_GRID);
        }
      }

      const filename = `sheet-${key}-${half.id}-${pageIdx}.png`;
      fs.writeFileSync(path.join(OUT_DIR, filename), encodePNG(width, height, canvas.data));

      sheets.push({
        file: filename,
        set: half.id,
        setLabel: half.label,
        rows: rowRange,
        width,
        height,
        populated,
        capacity: chunkRows.length * cols
      });
    }
  }

  return sheets;
}

// ============================================================================
// Main
// ============================================================================

function main() {
  if (!fs.existsSync(OUT_DIR)) {
    fs.mkdirSync(OUT_DIR, { recursive: true });
  }

  const cFilesMap = findExistingFilesMap(path.join(ROOT_DIR, 'c'));
  let cHasLower = false;
  for (const code of cFilesMap.keys()) {
    if (code.length === 2 && QANDY_LOWER.includes(code[1])) {
      cHasLower = true;
      break;
    }
  }

  const categories = [
    { key: 't', label: 'Tileset',    dir: 't/', cellW: 32, cellH: 32, rowsPerSheet: ROWS_TILE_ITEM, halves: HALVES },
    { key: 'i', label: 'Items',      dir: 'i/', cellW: 32, cellH: 32, rowsPerSheet: ROWS_TILE_ITEM, halves: HALVES },
    {
      key: 'c',
      label: 'Characters',
      dir: 'c/',
      cellW: 32,
      cellH: 64,
      rowsPerSheet: ROWS_CHAR,
      halves: (FORCE_ALL_C || cHasLower) ? HALVES : HALVES.filter(h => h.group === 'sym')
    }
  ];

  const index = {
    generated: new Date().toISOString(),
    columns: 13,
    upper: QANDY_UPPER,
    lower: QANDY_LOWER,
    sym: QANDY_SYM,
    sets: HALVES.reduce((acc, h) => {
      acc[h.id] = { label: h.label, chars: h.chars };
      return acc;
    }, {}),
    categories: {}
  };

  let totalSheets = 0;

  for (const cat of categories) {
    const srcDir = path.join(ROOT_DIR, cat.key);
    const filesMap = cat.key === 'c' ? cFilesMap : findExistingFilesMap(srcDir);
    if (!fs.existsSync(srcDir)) {
      console.warn(`[skip] Directory not found: ${srcDir}`);
      continue;
    }

    const spriteCache = new Map();
    const sheets = generateCategorySheets(cat, filesMap, spriteCache);
    totalSheets += sheets.length;

    const totalPop = sheets.reduce((s, x) => s + x.populated, 0);
    const totalCap = sheets.reduce((s, x) => s + x.capacity, 0);
    console.log(`[${cat.key}/] ${sheets.length} sheets generated (${totalPop}/${totalCap} registers populated)`);

    index.categories[cat.key] = {
      label: cat.label,
      dir: cat.dir,
      cellWidth: cat.cellW,
      cellHeight: cat.cellH,
      rowsPerSheet: cat.rowsPerSheet,
      sheets
    };
  }

  const indexPath = path.join(OUT_DIR, 'index.json');
  fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));
  console.log(`Done: ${totalSheets} PNG sheets + ${path.relative(ROOT_DIR, indexPath)} written to ${OUT_DIR}`);
}

main();
