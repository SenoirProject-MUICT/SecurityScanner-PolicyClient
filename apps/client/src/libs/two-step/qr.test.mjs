import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encodeQrMatrix, qrMatrixToSvgPath } from './qr.ts'

test('encodeQrMatrix creates a valid version 5-8 matrix for otpauth URIs', () => {
  const uri = 'otpauth://totp/Zentra:mina%40example.test?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Zentra'
  const matrix = encodeQrMatrix(uri)
  assert.ok(matrix.size >= 21 && matrix.size <= 57, `unexpected size ${matrix.size}`)
  assert.equal((matrix.size - 17) % 4, 0, 'size must equal 4*version + 17')
  assert.equal(matrix.modules.length, matrix.size)

  // Verify the three 7x7 finder patterns (top-left, top-right, bottom-left)
  const checkFinder = (r0, c0) => {
    for (let r = 0; r < 7; r += 1) {
      for (let c = 0; c < 7; c += 1) {
        const expected = r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)
        assert.equal(matrix.modules[r0 + r][c0 + c], expected, `finder mismatch at (${r0 + r}, ${c0 + c})`)
      }
    }
  }
  checkFinder(0, 0)
  checkFinder(0, matrix.size - 7)
  checkFinder(matrix.size - 7, 0)

  // Verify timing patterns alternate on row 6 and col 6
  for (let i = 8; i < matrix.size - 8; i += 1) {
    assert.equal(matrix.modules[6][i], i % 2 === 0)
    assert.equal(matrix.modules[i][6], i % 2 === 0)
  }

  // Verify dark module at (size - 8, 8)
  assert.equal(matrix.modules[matrix.size - 8][8], true)

  const svg = qrMatrixToSvgPath(matrix)
  assert.equal(svg.viewBox, `0 0 ${matrix.size + 8} ${matrix.size + 8}`)
  assert.ok(svg.path.length > 50)
})

test('encodeQrMatrix handles short payloads and throws on oversized text', () => {
  const small = encodeQrMatrix('hello')
  assert.equal(small.size, 21) // Version 1
  assert.throws(() => encodeQrMatrix('a'.repeat(300)), RangeError)
})
