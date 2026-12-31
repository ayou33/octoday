import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const source = fileURLToPath(new URL('../public/octoday-mark.svg', import.meta.url))
const icnsTarget = fileURLToPath(new URL('../server/assets/octoday.icns', import.meta.url))
const icoTarget = fileURLToPath(new URL('../server/assets/octoday.ico', import.meta.url))
const pngTarget = fileURLToPath(new URL('../server/assets/octoday.png', import.meta.url))
const svg = await readFile(source)
const viewBoxSize = 340

// Render each size directly from the vector source so small icons stay sharp, with a small margin for banners.
async function renderPng(size: number) {
  const inner = Math.round(size * 0.92)
  const mark = await sharp(svg, { density: (inner / viewBoxSize) * 72 })
    .resize(inner, inner)
    .png()
    .toBuffer()
  const offset = Math.floor((size - inner) / 2)
  return sharp({ create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: mark, left: offset, top: offset }])
    .png()
    .toBuffer()
}

function chunk(type: string, data: Buffer) {
  const header = Buffer.alloc(8)
  header.write(type, 0, 'ascii')
  header.writeUInt32BE(data.length + 8, 4)
  return Buffer.concat([header, data])
}

const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024]
const rendered = new Map<number, Buffer>()
for (const size of sizes) rendered.set(size, await renderPng(size))

const entries: Array<[string, number]> = [
  ['icp4', 16], ['ic11', 32], ['ic12', 64], ['ic07', 128],
  ['ic08', 256], ['ic13', 256], ['ic09', 512], ['ic14', 512], ['ic10', 1024],
]
const body = Buffer.concat(entries.map(([type, size]) => chunk(type, rendered.get(size)!)))
const header = Buffer.alloc(8)
header.write('icns', 0, 'ascii')
header.writeUInt32BE(body.length + 8, 4)

await mkdir(dirname(icnsTarget), { recursive: true })
await writeFile(icnsTarget, Buffer.concat([header, body]))
await writeFile(pngTarget, rendered.get(256)!)

// Windows ICO container with PNG-compressed 32-bit entries (supported since Windows Vista).
const icoSizes = [16, 24, 32, 48, 64, 128, 256]
const icoHeader = Buffer.alloc(6)
icoHeader.writeUInt16LE(0, 0)
icoHeader.writeUInt16LE(1, 2)
icoHeader.writeUInt16LE(icoSizes.length, 4)
const icoDirectory = Buffer.alloc(16 * icoSizes.length)
let icoOffset = icoHeader.length + icoDirectory.length
icoSizes.forEach((size, index) => {
  const image = rendered.get(size)!
  const base = index * 16
  icoDirectory.writeUInt8(size === 256 ? 0 : size, base)
  icoDirectory.writeUInt8(size === 256 ? 0 : size, base + 1)
  icoDirectory.writeUInt8(0, base + 2)
  icoDirectory.writeUInt8(0, base + 3)
  icoDirectory.writeUInt16LE(1, base + 4)
  icoDirectory.writeUInt16LE(32, base + 6)
  icoDirectory.writeUInt32LE(image.length, base + 8)
  icoDirectory.writeUInt32LE(icoOffset, base + 12)
  icoOffset += image.length
})
await writeFile(icoTarget, Buffer.concat([icoHeader, icoDirectory, ...icoSizes.map(size => rendered.get(size)!)]))
console.log(`Generated ${icnsTarget}, ${icoTarget}, ${pngTarget}`)
