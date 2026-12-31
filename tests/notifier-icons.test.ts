import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const icoFile = fileURLToPath(new URL('../server/assets/octoday.ico', import.meta.url))
const pngFile = fileURLToPath(new URL('../server/assets/octoday.png', import.meta.url))
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

test('Windows notification ICO contains 32-bit PNG icon entries from 16 to 256 pixels', async () => {
  const data = await readFile(icoFile)
  assert.equal(data.readUInt16LE(0), 0)
  assert.equal(data.readUInt16LE(2), 1)
  const count = data.readUInt16LE(4)
  assert.equal(count, 7)
  const sizes: number[] = []
  for (let index = 0; index < count; index++) {
    const base = 6 + index * 16
    const width = data[base] || 256
    const height = data[base + 1] || 256
    const bytes = data.readUInt32LE(base + 8)
    const offset = data.readUInt32LE(base + 12)
    assert.equal(width, height)
    assert.equal(data.readUInt16LE(base + 4), 1)
    assert.equal(data.readUInt16LE(base + 6), 32)
    assert.ok(offset + bytes <= data.length)
    const image = data.subarray(offset, offset + bytes)
    assert.deepEqual(image.subarray(0, 8), pngSignature)
    assert.equal(image.readUInt32BE(16), width)
    assert.equal(image.readUInt32BE(20), height)
    sizes.push(width)
  }
  assert.deepEqual(sizes, [16, 24, 32, 48, 64, 128, 256])
})

test('Linux notification PNG is a 256-pixel OctoDay icon with alpha channel', async () => {
  const data = await readFile(pngFile)
  assert.deepEqual(data.subarray(0, 8), pngSignature)
  assert.equal(data.readUInt32BE(16), 256)
  assert.equal(data.readUInt32BE(20), 256)
  assert.equal(data[24], 8)
  assert.equal(data[25], 6)
})
