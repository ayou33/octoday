import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { basename, join, relative, resolve, sep } from 'node:path'

const fontDir = fileURLToPath(new URL('../../src/assets/fonts/harmonyos-sans-sc/', import.meta.url))
const licensePath = fileURLToPath(new URL('../../public/fonts/LICENSE-HarmonyOS-Sans.txt', import.meta.url))
const publicPrefix = '/collab-assets/fonts/'
const slicePattern = /^[a-z0-9-]+\.woff2$/
const licenseName = 'LICENSE-HarmonyOS-Sans.txt'

type FontManifest = { css: string; slices: ReadonlySet<string> }

let cached: Promise<FontManifest | null> | undefined

// Reuse the workbench font-face metadata, exposing only its declared woff2 slices on the collaboration origin.
function loadManifest() {
  cached ??= readFile(join(fontDir, 'harmonyos-sans-sc.css'), 'utf8').then(source => {
    const slices = new Set<string>()
    for (const match of source.matchAll(/url\('\.\/([^']+)'\)/g)) {
      const name = match[1]
      if (slicePattern.test(name) && basename(name) === name) slices.add(name)
    }
    const css = source.replace(/url\('\.\/([^']+)'\)/g, (raw, name: string) =>
      slices.has(name) ? `url('${publicPrefix}${name}')` : raw)
    return { css, slices }
  }).catch(() => null)
  return cached
}

export async function guestFontCss(): Promise<string> {
  return (await loadManifest())?.css ?? ''
}

export async function readGuestFontAsset(name: string): Promise<{ data: Buffer; mime: string } | null> {
  if (name === licenseName) {
    const data = await readFile(licensePath).catch(() => null)
    return data ? { data, mime: 'text/plain; charset=utf-8' } : null
  }
  if (!slicePattern.test(name)) return null
  const manifest = await loadManifest()
  if (!manifest?.slices.has(name)) return null
  const file = resolve(fontDir, name)
  const rel = relative(fontDir, file)
  if (!rel || rel.startsWith('..') || rel.includes(sep)) return null
  const data = await readFile(file).catch(() => null)
  return data ? { data, mime: 'font/woff2' } : null
}
