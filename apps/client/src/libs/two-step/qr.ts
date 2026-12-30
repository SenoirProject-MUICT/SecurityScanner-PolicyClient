/**
 * Compact ISO/IEC 18004 byte-mode QR code encoder (versions 1-10, EC level M).
 * Zero external dependencies so enrollment QR codes render offline without touching lockfiles.
 */

export type QrMatrix = {
  size: number
  modules: boolean[][]
}

type VersionSpec = {
  version: number
  totalDataBytes: number
  ecPerBlock: number
  blocks: Array<{ count: number; dataBytes: number }>
  alignment: number[]
}

// Capacity and block structure for Error Correction Level M (ISO/IEC 18004 Table 9).
const VERSION_SPECS: VersionSpec[] = [
  { version: 1, totalDataBytes: 16, ecPerBlock: 10, blocks: [{ count: 1, dataBytes: 16 }], alignment: [] },
  { version: 2, totalDataBytes: 28, ecPerBlock: 16, blocks: [{ count: 1, dataBytes: 28 }], alignment: [6, 18] },
  { version: 3, totalDataBytes: 44, ecPerBlock: 26, blocks: [{ count: 1, dataBytes: 44 }], alignment: [6, 22] },
  { version: 4, totalDataBytes: 64, ecPerBlock: 18, blocks: [{ count: 2, dataBytes: 32 }], alignment: [6, 26] },
  { version: 5, totalDataBytes: 86, ecPerBlock: 24, blocks: [{ count: 2, dataBytes: 43 }], alignment: [6, 30] },
  { version: 6, totalDataBytes: 108, ecPerBlock: 16, blocks: [{ count: 4, dataBytes: 27 }], alignment: [6, 34] },
  { version: 7, totalDataBytes: 124, ecPerBlock: 18, blocks: [{ count: 4, dataBytes: 31 }], alignment: [6, 22, 38] },
  { version: 8, totalDataBytes: 154, ecPerBlock: 22, blocks: [{ count: 2, dataBytes: 38 }, { count: 2, dataBytes: 39 }], alignment: [6, 24, 42] },
  { version: 9, totalDataBytes: 182, ecPerBlock: 22, blocks: [{ count: 3, dataBytes: 36 }, { count: 2, dataBytes: 37 }], alignment: [6, 26, 46] },
  { version: 10, totalDataBytes: 216, ecPerBlock: 26, blocks: [{ count: 4, dataBytes: 43 }, { count: 1, dataBytes: 44 }], alignment: [6, 28, 50] },
]

// GF(256) log/exp tables with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d).
const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let value = 1
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = value
    GF_LOG[value] = i
    value <<= 1
    if (value & 0x100) value ^= 0x11d
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255]
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function polyMul(p: number[], q: number[]): number[] {
  const out = new Array<number>(p.length + q.length - 1).fill(0)
  for (let i = 0; i < p.length; i += 1) {
    for (let j = 0; j < q.length; j += 1) out[i + j] ^= gfMul(p[i], q[j])
  }
  return out
}

function generatorPoly(degree: number): number[] {
  let poly = [1]
  for (let i = 0; i < degree; i += 1) poly = polyMul(poly, [1, GF_EXP[i]])
  return poly
}

function reedSolomon(data: number[], ecLength: number): number[] {
  const gen = generatorPoly(ecLength)
  const remainder = new Array<number>(ecLength).fill(0)
  for (const byte of data) {
    const factor = byte ^ remainder[0]
    remainder.shift()
    remainder.push(0)
    if (factor !== 0) {
      for (let i = 0; i < ecLength; i += 1) remainder[i] ^= gfMul(gen[i + 1], factor)
    }
  }
  return remainder
}

function bchRemainder(value: number, poly: number): number {
  const polyBits = 32 - Math.clz32(poly)
  let rem = value
  while (32 - Math.clz32(rem) >= polyBits) {
    rem ^= poly << (32 - Math.clz32(rem) - polyBits)
  }
  return rem
}

function formatInfoBits(mask: number): number {
  // EC level M is 0b00.
  const data = (0b00 << 3) | (mask & 7)
  const rem = bchRemainder(data << 10, 0b10100110111)
  return ((data << 10) | rem) ^ 0b101010000010010
}

function versionInfoBits(version: number): number {
  return (version << 12) | bchRemainder(version << 12, 0b1111100100101)
}

function pickSpec(byteLength: number): VersionSpec {
  for (const spec of VERSION_SPECS) {
    const countBits = spec.version <= 9 ? 8 : 16
    const headerBits = 4 + countBits
    const capacity = Math.floor((spec.totalDataBytes * 8 - headerBits) / 8)
    if (byteLength <= capacity) return spec
  }
  throw new RangeError(`QR payload too long (${byteLength} bytes; max 213).`)
}

function encodeCodewords(bytes: Uint8Array, spec: VersionSpec): number[] {
  const bits: number[] = []
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((val >>> i) & 1)
  }

  // Byte mode indicator 0100
  pushBits(0b0100, 4)
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16)
  for (const byte of bytes) pushBits(byte, 8)

  const totalDataBits = spec.totalDataBytes * 8
  const terminator = Math.min(4, totalDataBits - bits.length)
  pushBits(0, terminator)
  while (bits.length % 8 !== 0) bits.push(0)

  const data: number[] = []
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let b = 0; b < 8; b += 1) byte = (byte << 1) | bits[i + b]
    data.push(byte)
  }
  const padBytes = [0xec, 0x11]
  let padIdx = 0
  while (data.length < spec.totalDataBytes) {
    data.push(padBytes[padIdx % 2])
    padIdx += 1
  }

  // Split into RS blocks and interleave data + EC codewords.
  const dataBlocks: number[][] = []
  const ecBlocks: number[][] = []
  let offset = 0
  for (const group of spec.blocks) {
    for (let i = 0; i < group.count; i += 1) {
      const slice = data.slice(offset, offset + group.dataBytes)
      offset += group.dataBytes
      dataBlocks.push(slice)
      ecBlocks.push(reedSolomon(slice, spec.ecPerBlock))
    }
  }

  const out: number[] = []
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length))
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) if (i < block.length) out.push(block[i])
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const block of ecBlocks) out.push(block[i])
  }
  return out
}

function makeMaskFn(mask: number): (r: number, c: number) => boolean {
  switch (mask) {
    case 0: return (r, c) => (r + c) % 2 === 0
    case 1: return (r) => r % 2 === 0
    case 2: return (_r, c) => c % 3 === 0
    case 3: return (r, c) => (r + c) % 3 === 0
    case 4: return (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5: return (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0
    case 6: return (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
    default: return (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  }
}

function penaltyScore(modules: boolean[][]): number {
  const n = modules.length
  let score = 0
  let darkCount = 0

  // Rule 1: runs of 5+ identical modules in rows/cols
  for (let i = 0; i < n; i += 1) {
    let rowRun = 1
    let colRun = 1
    if (modules[i][0]) darkCount += 1
    for (let j = 1; j < n; j += 1) {
      if (modules[i][j]) darkCount += 1
      if (modules[i][j] === modules[i][j - 1]) rowRun += 1
      else {
        if (rowRun >= 5) score += 3 + (rowRun - 5)
        rowRun = 1
      }
      if (modules[j][i] === modules[j - 1][i]) colRun += 1
      else {
        if (colRun >= 5) score += 3 + (colRun - 5)
        colRun = 1
      }
    }
    if (rowRun >= 5) score += 3 + (rowRun - 5)
    if (colRun >= 5) score += 3 + (colRun - 5)
  }

  // Rule 2: 2x2 blocks of same color
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const v = modules[r][c]
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) score += 3
    }
  }

  // Rule 3: finder-like pattern 1:1:3:1:1 preceded or followed by 4 light modules
  const patA = [true, false, true, true, true, false, true, false, false, false, false]
  const patB = [false, false, false, false, true, false, true, true, true, false, true]
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j <= n - 11; j += 1) {
      let rowA = true; let rowB = true; let colA = true; let colB = true
      for (let k = 0; k < 11; k += 1) {
        if (modules[i][j + k] !== patA[k]) rowA = false
        if (modules[i][j + k] !== patB[k]) rowB = false
        if (modules[j + k][i] !== patA[k]) colA = false
        if (modules[j + k][i] !== patB[k]) colB = false
      }
      if (rowA) score += 40
      if (rowB) score += 40
      if (colA) score += 40
      if (colB) score += 40
    }
  }

  // Rule 4: balance of dark vs light modules
  const pct = (darkCount * 100) / (n * n)
  const deviation = Math.abs(pct - 50)
  score += Math.floor(deviation / 5) * 10
  return score
}

function createBaseMatrix(spec: VersionSpec): { modules: boolean[][]; reserved: boolean[][] } {
  const size = spec.version * 4 + 17
  const modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))
  const reserved = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))

  const set = (r: number, c: number, dark: boolean) => {
    modules[r][c] = dark
    reserved[r][c] = true
  }

  const drawFinder = (top: number, left: number) => {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const rr = top + r
        const cc = left + c
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue
        const inBorder = r === 0 || r === 6 || c === 0 || c === 6
        const inCore = r >= 2 && r <= 4 && c >= 2 && c <= 4
        const inBox = r >= 0 && r <= 6 && c >= 0 && c <= 6
        set(rr, cc, inBox && (inBorder || inCore))
      }
    }
  }

  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    set(6, i, i % 2 === 0)
    set(i, 6, i % 2 === 0)
  }

  // Alignment patterns (skip only the three finder corners, NOT timing-line centers in v7-10)
  const centers = spec.alignment
  const last = centers.length - 1
  for (let ri = 0; ri < centers.length; ri += 1) {
    for (let ci = 0; ci < centers.length; ci += 1) {
      if ((ri === 0 && ci === 0) || (ri === 0 && ci === last) || (ri === last && ci === 0)) continue
      const rCenter = centers[ri]
      const cCenter = centers[ci]
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc))
          set(rCenter + dr, cCenter + dc, dist === 2 || dist === 0)
        }
      }
    }
  }

  // Dark module
  set(size - 8, 8, true)

  // Reserve format info strips
  for (let i = 0; i < 9; i += 1) {
    if (!reserved[8][i]) reserved[8][i] = true
    if (!reserved[i][8]) reserved[i][8] = true
  }
  for (let i = 0; i < 8; i += 1) {
    reserved[8][size - 1 - i] = true
    reserved[size - 1 - i][8] = true
  }

  // Version info for v7+
  if (spec.version >= 7) {
    const info = versionInfoBits(spec.version)
    for (let i = 0; i < 18; i += 1) {
      const bit = ((info >>> i) & 1) === 1
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      set(b, a, bit)
      set(a, b, bit)
    }
  }

  return { modules, reserved }
}

function writeFormatInfo(modules: boolean[][], mask: number): void {
  const size = modules.length
  const bits = formatInfoBits(mask)
  const bit = (i: number) => ((bits >>> i) & 1) === 1

  // Copy 1 (top-left finder): LSB at [0][8], MSB at [8][0], skipping timing row/col 6.
  for (let i = 0; i < 6; i += 1) modules[i][8] = bit(i)
  modules[7][8] = bit(6)
  modules[8][8] = bit(7)
  modules[8][7] = bit(8)
  for (let i = 9; i < 15; i += 1) modules[8][14 - i] = bit(i)

  // Copy 2 (top-right horizontal + bottom-left vertical): LSB at [8][size-1], MSB at [size-1][8].
  for (let i = 0; i < 8; i += 1) modules[8][size - 1 - i] = bit(i)
  for (let i = 8; i < 15; i += 1) modules[size - 15 + i][8] = bit(i)
  modules[size - 8][8] = true
}

function placeData(modules: boolean[][], reserved: boolean[][], codewords: number[], mask: number): void {
  const size = modules.length
  const maskFn = makeMaskFn(mask)
  let bitIdx = 0
  const totalBits = codewords.length * 8
  let upward = true

  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col -= 1
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step
      for (let dc = 0; dc < 2; dc += 1) {
        const c = col - dc
        if (reserved[row][c]) continue
        let dark = false
        if (bitIdx < totalBits) {
          dark = ((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) === 1
          bitIdx += 1
        }
        modules[row][c] = maskFn(row, c) ? !dark : dark
      }
    }
    upward = !upward
  }
}

export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text)
  const spec = pickSpec(bytes.length)
  const codewords = encodeCodewords(bytes, spec)
  const { modules: base, reserved } = createBaseMatrix(spec)

  let bestScore = Number.POSITIVE_INFINITY
  let bestModules: boolean[][] = base
  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = base.map((row) => row.slice())
    placeData(candidate, reserved, codewords, mask)
    writeFormatInfo(candidate, mask)
    const score = penaltyScore(candidate)
    if (score < bestScore) {
      bestScore = score
      bestModules = candidate
    }
  }
  return { size: bestModules.length, modules: bestModules }
}

/** Converts a QR matrix to a compact SVG path string with a 4-module quiet zone. */
export function qrMatrixToSvgPath(matrix: QrMatrix, quietZone = 4): { viewBox: string; path: string } {
  const total = matrix.size + quietZone * 2
  const parts: string[] = []
  for (let r = 0; r < matrix.size; r += 1) {
    for (let c = 0; c < matrix.size; c += 1) {
      if (matrix.modules[r][c]) parts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`)
    }
  }
  return { viewBox: `0 0 ${total} ${total}`, path: parts.join('') }
}
