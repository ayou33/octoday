import assert from 'node:assert/strict'
import test from 'node:test'
import { guestFontCss, readGuestFontAsset } from '../server/collaboration/guest-fonts.ts'

test('Guest font: reuse chunk declarations, restrict accessible filenames, and provide license text', async () => {
  const css = await guestFontCss()
  assert.equal((css.match(/@font-face/g) ?? []).length, 32)
  assert.match(css, /url\('\/collab-assets\/fonts\/latin\.woff2'\)/)
  assert.ok(!css.includes("url('./"))

  const latin = await readGuestFontAsset('latin.woff2')
  assert.ok(latin)
  assert.equal(latin.mime, 'font/woff2')
  assert.equal(latin.data.subarray(0, 4).toString('ascii'), 'wOF2')

  for (const name of ['../../package.json', '..%2Fpackage.json', 'harmonyos-sans-sc.css', 'unknown.woff2', 'latin.woff2.map', 'latin.woff2/extra']) {
    assert.equal(await readGuestFontAsset(name), null, name)
  }

  const license = await readGuestFontAsset('LICENSE-HarmonyOS-Sans.txt')
  assert.ok(license)
  assert.equal(license.mime, 'text/plain; charset=utf-8')
  assert.ok(license.data.length > 0)
})
