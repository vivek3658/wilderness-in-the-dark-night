// Zero-dependency ISO/IEC 18004 QR Code Generator (Byte mode, Versions 1-8, EC Level L)
// Outputs crisp SVG markup or matrix for instant scannable room invites.

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGenerator(ecCount) {
  let poly = [1];
  for (let i = 0; i < ecCount; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecCount) {
  const gen = rsGenerator(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data, 0);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

// [version]: [size, totalDataCodewords, ecPerBlock, blocksG1, dataPerG1, blocksG2, dataPerG2, alignmentCenters]
const QR_SPECS = {
  1: [21, 19, 7, 1, 19, 0, 0, []],
  2: [25, 34, 10, 1, 34, 0, 0, [6, 18]],
  3: [29, 55, 15, 1, 55, 0, 0, [6, 22]],
  4: [33, 80, 20, 1, 80, 0, 0, [6, 26]],
  5: [37, 108, 26, 1, 108, 0, 0, [6, 30]],
  6: [41, 136, 18, 2, 68, 0, 0, [6, 34]],
  7: [45, 156, 20, 2, 78, 0, 0, [6, 22, 38]],
  8: [49, 194, 24, 2, 97, 0, 0, [6, 24, 42]]
};

function encodeBytes(text) {
  return new TextEncoder().encode(text);
}

function selectVersion(byteLen) {
  for (let v = 1; v <= 8; v++) {
    const totalData = QR_SPECS[v][1];
    // 4-bit mode + 8-bit length + bytes + 4-bit terminator fits inside totalData * 8 bits
    if (4 + 8 + byteLen * 8 <= totalData * 8) return v;
  }
  throw new Error('QR payload too long');
}

function buildCodewords(bytes, version) {
  const [, totalData, ecPerBlock, g1Count, g1Len, g2Count, g2Len] = QR_SPECS[version];
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = totalData * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i + b];
    data.push(byte);
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (data.length < totalData) {
    data.push(padBytes[padIdx % 2]);
    padIdx++;
  }

  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let i = 0; i < g1Count; i++) {
    const blk = data.slice(offset, offset + g1Len);
    offset += g1Len;
    dataBlocks.push(blk);
    ecBlocks.push(Array.from(rsRemainder(blk, ecPerBlock)));
  }
  for (let i = 0; i < g2Count; i++) {
    const blk = data.slice(offset, offset + g2Len);
    offset += g2Len;
    dataBlocks.push(blk);
    ecBlocks.push(Array.from(rsRemainder(blk, ecPerBlock)));
  }

  const interleaved = [];
  const maxDataLen = Math.max(g1Len, g2Len);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) interleaved.push(blk[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const ec of ecBlocks) {
      interleaved.push(ec[i]);
    }
  }
  return interleaved;
}

function createMatrix(version) {
  const size = QR_SPECS[version][0];
  const grid = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setFixed = (r, c, val) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      grid[r][c] = val ? 1 : 0;
      reserved[r][c] = 1;
    }
  };

  const drawFinder = (top, left) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = top + r;
        const cc = left + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const dark = inOuter && (
          r === 0 || r === 6 || c === 0 || c === 6 ||
          (r >= 2 && r <= 4 && c >= 2 && c <= 4)
        );
        setFixed(rr, cc, dark);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0;
    setFixed(6, i, dark);
    setFixed(i, 6, dark);
  }

  // Alignment patterns
  const centers = QR_SPECS[version][7];
  for (const r of centers) {
    for (const c of centers) {
      if (reserved[r][c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
          setFixed(r + dr, c + dc, dark);
        }
      }
    }
  }

  // Dark module
  setFixed(4 * version + 9, 8, true);

  // Reserve format info zones
  for (let i = 0; i < 9; i++) {
    if (!reserved[8][i]) reserved[8][i] = 1;
    if (!reserved[i][8]) reserved[i][8] = 1;
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = 1;
    reserved[size - 1 - i][8] = 1;
  }

  // Reserve version info zones for version >= 7
  if (version >= 7) {
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < 3; c++) {
        reserved[r][size - 11 + c] = 1;
        reserved[size - 11 + c][r] = 1;
      }
    }
  }

  return { size, grid, reserved };
}

function placeData(matrix, codewords) {
  const { size, grid, reserved } = matrix;
  const bits = [];
  for (const cw of codewords) {
    for (let b = 7; b >= 0; b--) bits.push((cw >> b) & 1);
  }

  let bitIdx = 0;
  let dirUp = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--; // Skip timing column
    for (let i = 0; i < size; i++) {
      const row = dirUp ? size - 1 - i : i;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (!reserved[row][c]) {
          grid[row][c] = bitIdx < bits.length ? bits[bitIdx++] : 0;
        }
      }
    }
    dirUp = !dirUp;
  }
}

const MASK_FNS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
];

function computeFormatBits(maskIdx) {
  // EC level L = 01
  const data = (0b01 << 3) | maskIdx;
  let d = data << 10;
  const gen = 0b10100110111;
  for (let i = 14; i >= 10; i--) {
    if ((d >> i) & 1) d ^= gen << (i - 10);
  }
  return ((data << 10) | d) ^ 0b101010000010010;
}

function computeVersionBits(version) {
  let d = version << 12;
  const gen = 0b1111100100101;
  for (let i = 17; i >= 12; i--) {
    if ((d >> i) & 1) d ^= gen << (i - 12);
  }
  return (version << 12) | d;
}

function writeMetadata(grid, size, version, maskIdx) {
  const fmt = computeFormatBits(maskIdx);
  const coords1 = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
  ];
  for (let i = 0; i < 15; i++) {
    const bit = (fmt >> (14 - i)) & 1;
    const [r1, c1] = coords1[i];
    grid[r1][c1] = bit;
    if (i < 8) grid[size - 1 - i][8] = bit;
    else grid[8][size - 15 + i] = bit;
  }

  if (version >= 7) {
    const verBits = computeVersionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = (verBits >> i) & 1;
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      grid[r][c] = bit;
      grid[c][r] = bit;
    }
  }
}

function penaltyScore(grid, size) {
  let score = 0;
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (grid[r][c] === grid[r][c - 1]) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else run = 1;
    }
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (grid[r][c] === grid[r - 1][c]) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else run = 1;
    }
  }
  return score;
}

export function generateQrMatrix(text) {
  const bytes = encodeBytes(String(text || ''));
  const version = selectVersion(bytes.length);
  const codewords = buildCodewords(bytes, version);
  const base = createMatrix(version);
  placeData(base, codewords);

  let bestMask = 0;
  let bestScore = Infinity;
  let bestGrid = null;

  for (let m = 0; m < 8; m++) {
    const g = base.grid.map((row) => Int8Array.from(row));
    const fn = MASK_FNS[m];
    for (let r = 0; r < base.size; r++) {
      for (let c = 0; c < base.size; c++) {
        if (!base.reserved[r][c] && fn(r, c)) {
          g[r][c] ^= 1;
        }
      }
    }
    writeMetadata(g, base.size, version, m);
    const sc = penaltyScore(g, base.size);
    if (sc < bestScore) {
      bestScore = sc;
      bestMask = m;
      bestGrid = g;
    }
  }

  return { size: base.size, version, mask: bestMask, grid: bestGrid };
}

export function generateQrSvg(text, { fg = '#0c0e13', bg = '#ffffff', quiet = 3 } = {}) {
  const { size, grid } = generateQrMatrix(text);
  const full = size + quiet * 2;
  let paths = '';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (grid[r][c] === 1) {
        paths += `M${c + quiet},${r + quiet}h1v1h-1z`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges" role="img" aria-label="QR Invite Code"><rect width="${full}" height="${full}" fill="${bg}" rx="2"/><path d="${paths}" fill="${fg}"/></svg>`;
}
