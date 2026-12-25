import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const source = fileURLToPath(new URL('../public/octoday-mark.svg', import.meta.url))
const target = fileURLToPath(new URL('../server/assets/octoday.icns', import.meta.url))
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

const sizes = [16, 32, 64, 128, 256, 512, 1024]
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

await mkdir(dirname(target), { recursive: true })
await writeFile(target, Buffer.concat([header, body]))
console.log(`已生成 ${target}`)
