import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TextDecoder, TextEncoder } from 'node:util'
import { encodeQrMatrix, qrMatrixToSvgPath } from './qr.ts'

// Independent ISO/IEC 18004 format-info + data-stream decoder for EC level M (versions 1-10)
const VERSION_SPECS = [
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

function maskFn(mask) {
  return [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ][mask]
}

function readFormatCopy1(m) {
  const coords = [
    [0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8],
    [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
  ]
  let bits = 0
  for (let i = 0; i < 15; i += 1) {
    if (m[coords[i][0]][coords[i][1]]) bits |= (1 << i)
  }
  return bits
}

function readFormatCopy2(m) {
  const n = m.length
  let bits = 0
  for (let i = 0; i < 8; i += 1) {
    if (m[8][n - 1 - i]) bits |= (1 << i)
  }
  for (let i = 8; i < 15; i += 1) {
    if (m[n - 15 + i][8]) bits |= (1 << i)
  }
  return bits
}

function decodeQrBytePayload(matrix) {
  const n = matrix.size
  const version = (n - 17) / 4
  const spec = VERSION_SPECS[version - 1]
  assert.ok(spec, `unsupported version ${version}`)

  const fmt1 = readFormatCopy1(matrix.modules)
  const fmt2 = readFormatCopy2(matrix.modules)
  assert.equal(fmt1, fmt2, 'both format info copies must match identically')
  assert.equal(matrix.modules[n - 8][8], true, 'fixed dark module must be preserved')

  const unmaskedFmt = fmt1 ^ 0b101010000010010
  const dataFmt = unmaskedFmt >>> 10
  const ecLevel = dataFmt >>> 3
  const maskId = dataFmt & 7
  assert.equal(ecLevel, 0b00, 'EC level M must decode as 0b00')

  // Build reserved mask independently (finder corners skipped, timing-line alignment centers drawn)
  const res = Array.from({ length: n }, () => new Array(n).fill(false))
  const markFinder = (r0, c0) => {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const rr = r0 + r; const cc = c0 + c
        if (rr >= 0 && rr < n && cc >= 0 && cc < n) res[rr][cc] = true
      }
    }
  }
  markFinder(0, 0); markFinder(0, n - 7); markFinder(n - 7, 0)
  for (let i = 8; i < n - 8; i += 1) { res[6][i] = true; res[i][6] = true }
  const last = spec.alignment.length - 1
  for (let ri = 0; ri < spec.alignment.length; ri += 1) {
    for (let ci = 0; ci < spec.alignment.length; ci += 1) {
      if ((ri === 0 && ci === 0) || (ri === 0 && ci === last) || (ri === last && ci === 0)) continue
      const rc = spec.alignment[ri]; const cc = spec.alignment[ci]
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) res[rc + dr][cc + dc] = true
      }
    }
  }
  res[n - 8][8] = true
  for (let i = 0; i < 9; i += 1) { res[8][i] = true; res[i][8] = true }
  for (let i = 0; i < 8; i += 1) { res[8][n - 1 - i] = true; res[n - 1 - i][8] = true }
  if (version >= 7) {
    for (let i = 0; i < 18; i += 1) {
      const a = n - 11 + (i % 3); const b = Math.floor(i / 3)
      res[b][a] = true; res[a][b] = true
    }
  }

  // Read interleaved codewords
  const isMasked = maskFn(maskId)
  const bits = []
  let upward = true
  for (let col = n - 1; col >= 1; col -= 2) {
    if (col === 6) col -= 1
    for (let step = 0; step < n; step += 1) {
      const row = upward ? n - 1 - step : step
      for (let dc = 0; dc < 2; dc += 1) {
        const c = col - dc
        if (res[row][c]) continue
        const raw = matrix.modules[row][c]
        bits.push((isMasked(row, c) ? !raw : raw) ? 1 : 0)
      }
    }
    upward = !upward
  }
  const codewords = []
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    let b = 0
    for (let k = 0; k < 8; k += 1) b = (b << 1) | bits[i + k]
    codewords.push(b)
  }

  // De-interleave data blocks
  const blockData = spec.blocks.flatMap((g) => Array.from({ length: g.count }, () => ({ cap: g.dataBytes, bytes: [] })))
  let idx = 0
  const maxLen = Math.max(...blockData.map((b) => b.cap))
  for (let i = 0; i < maxLen; i += 1) {
    for (const blk of blockData) {
      if (i < blk.cap) blk.bytes.push(codewords[idx++])
    }
  }
  const dataBytes = blockData.flatMap((blk) => blk.bytes)

  // Read byte-mode header and payload
  let bitPos = 0
  const take = (len) => {
    let v = 0
    for (let i = 0; i < len; i += 1) {
      v = (v << 1) | ((dataBytes[bitPos >>> 3] >>> (7 - (bitPos & 7))) & 1)
      bitPos += 1
    }
    return v
  }
  assert.equal(take(4), 0b0100, 'mode must be byte mode (0100)')
  const byteLen = take(version <= 9 ? 8 : 16)
  const payload = new Uint8Array(byteLen)
  for (let i = 0; i < byteLen; i += 1) payload[i] = take(8)
  return new TextDecoder().decode(payload)
}

test('encodeQrMatrix encodes and decodes a full backend provisioning URI (version 7+ with alignment on timing lines)', () => {
  const uri = 'otpauth://totp/Zentra:mina%40example.test?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Zentra&algorithm=SHA1&digits=6&period=30'
  assert.ok(new TextEncoder().encode(uri).length > 106, 'backend URI should require version 7+')
  const matrix = encodeQrMatrix(uri)
  const version = (matrix.size - 17) / 4
  assert.ok(version >= 7, `expected version 7+, got ${version}`)
  const spec = VERSION_SPECS[version - 1]
  const mid = spec.alignment[1]

  // Verify the timing-line alignment patterns at (6, mid) and (mid, 6)
  const checkAlignment = (rc, cc) => {
    for (let dr = -2; dr <= 2; dr += 1) {
      for (let dc = -2; dc <= 2; dc += 1) {
        const dist = Math.max(Math.abs(dr), Math.abs(dc))
        assert.equal(matrix.modules[rc + dr][cc + dc], dist === 2 || dist === 0, `alignment mismatch at (${rc + dr}, ${cc + dc})`)
      }
    }
  }
  checkAlignment(6, mid)
  checkAlignment(mid, 6)

  // Decode independently and compare byte-for-byte
  const decoded = decodeQrBytePayload(matrix)
  assert.equal(decoded, uri)

  const svg = qrMatrixToSvgPath(matrix)
  assert.equal(svg.viewBox, `0 0 ${matrix.size + 8} ${matrix.size + 8}`)
  assert.ok(svg.path.length > 100)
})

test('encodeQrMatrix encodes and decodes version 7 specifically (110 bytes)', () => {
  const uri = 'otpauth://totp/Zentra:a%40b.co?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Zentra&algorithm=SHA1&digits=6&period=30'
  const matrix = encodeQrMatrix(uri)
  assert.equal((matrix.size - 17) / 4, 7)
  assert.equal(decodeQrBytePayload(matrix), uri)
})

test('encodeQrMatrix encodes and decodes a short payload (version 1) and throws on oversized text', () => {
  const matrix = encodeQrMatrix('hello')
  assert.equal(matrix.size, 21)
  assert.equal(decodeQrBytePayload(matrix), 'hello')
  assert.throws(() => encodeQrMatrix('a'.repeat(300)), RangeError)
})
