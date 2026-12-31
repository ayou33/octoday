import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Store } from '../server/storage/index.ts'
import { normalizeProjectEmoji } from '../shared/project-icons.ts'
import { configSchemas, projectWriteSchema } from '../shared/schemas.ts'

test('normalizeProjectEmoji accepts a single grapheme and rejects extra content', () => {
  assert.equal(normalizeProjectEmoji('🐙'), '🐙')
  assert.equal(normalizeProjectEmoji(' 文件夹 '), undefined)
  assert.equal(normalizeProjectEmoji('文'), undefined)
  assert.equal(normalizeProjectEmoji('🐙🚀'), undefined)
  assert.equal(normalizeProjectEmoji(''), undefined)
})

test('Project icon schema accepts emoji / image and validates mutually exclusive upload', () => {
  const emoji = configSchemas.projects.parse({
    name: '示例', directory: process.cwd(), description: '', testCommand: null,
    icon: { kind: 'emoji', emoji: '🐙' },
  })
  assert.deepEqual(emoji.icon, { kind: 'emoji', emoji: '🐙' })

  const image = projectWriteSchema.parse({
    name: '示例', directory: process.cwd(), description: '', testCommand: null,
    icon: { kind: 'image', mimeType: 'image/png' },
    iconImage: { mimeType: 'image/png', data: Buffer.from('89504e470d0a1a0a', 'hex').toString('base64') },
  })
  assert.equal(image.icon?.kind, 'image')
  assert.equal(image.iconImage?.mimeType, 'image/png')

  assert.throws(() => projectWriteSchema.parse({
    name: '示例', directory: process.cwd(), description: '', testCommand: null,
    icon: { kind: 'emoji', emoji: '🐙' },
    iconImage: { mimeType: 'image/png', data: Buffer.from('89504e470d0a1a0a', 'hex').toString('base64') },
  }))
})

test('Project icons write to the data directory and can be read and cleared', t => {
  const directory = mkdtempSync(join(tmpdir(), 'octoday-icon-'))
  const store = new Store(join(directory, 'workbench.sqlite'))
  t.after(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const project = store.saveConfig('projects', {
    name: '图标项目', directory: process.cwd(), description: '', testCommand: null,
    icon: { kind: 'image', mimeType: 'image/png', revision: 1 },
  })
  const png = Buffer.from('89504e470d0a1a0a00000000', 'hex')
  store.writeProjectIcon(project.id, { mimeType: 'image/png', data: png.toString('base64') })
  assert.equal(store.hasProjectIcon(project.id), true)
  const read = store.readProjectIcon(project.id)
  assert.equal(read.mimeType, 'image/png')
  assert.deepEqual(read.bytes, png)
  store.deleteProjectIcon(project.id)
  assert.equal(store.hasProjectIcon(project.id), false)
})

test('Project icons accept SVG and reject oversized content', t => {
  const directory = mkdtempSync(join(tmpdir(), 'octoday-icon-svg-'))
  const store = new Store(join(directory, 'workbench.sqlite'))
  t.after(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const project = store.saveConfig('projects', {
    name: 'SVG 图标', directory: process.cwd(), description: '', testCommand: null,
    icon: { kind: 'image', mimeType: 'image/svg+xml', revision: 1 },
  })
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7"/></svg>')
  store.writeProjectIcon(project.id, { mimeType: 'image/svg+xml', data: svg.toString('base64') })
  const read = store.readProjectIcon(project.id)
  assert.equal(read.mimeType, 'image/svg+xml')
  assert.deepEqual(read.bytes, svg)

  const accepted = projectWriteSchema.parse({
    name: '示例', directory: process.cwd(), description: '', testCommand: null,
    icon: { kind: 'image', mimeType: 'image/svg+xml' },
    iconImage: { mimeType: 'image/svg+xml', data: svg.toString('base64') },
  })
  assert.equal(accepted.iconImage?.mimeType, 'image/svg+xml')

  assert.throws(() => store.writeProjectIcon(project.id, {
    mimeType: 'image/svg+xml',
    data: Buffer.alloc(1024 * 1024 + 1, 0x20).toString('base64'),
  }), /项目图标最大 1 MB/)
  assert.throws(() => store.writeProjectIcon(project.id, {
    mimeType: 'image/svg+xml',
    data: Buffer.from('<?xml version="1.0"?><not-svg/>').toString('base64'),
  }), /图片格式与内容不符/)
})
