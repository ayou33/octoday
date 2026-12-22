import { request as nodeHttpsRequest } from 'node:https'
import type { IncomingHttpHeaders } from 'node:http'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { defaultPreferences } from '../../shared/preferences.ts'
import type { Preferences } from '../../shared/preferences.ts'
import type { Project } from '../../shared/contracts.ts'
import { Store } from '../../server/storage/index.ts'
import { CollaborationService, type CollaborationServiceOptions } from './service.ts'
import type { CollaborationDefaults, CollaborationInviteKind } from './collaboration.ts'

export type TestEnvironment = {
  dir: string
  projectDirectory: string
  store: Store
  service: CollaborationService
  preferences: Preferences
  project: Project
  iterationId: string
  engineId: string
  clock: { value: number; advance(ms: number): number }
  cleanup(): void
}

export function setupCollaboration(options: CollaborationServiceOptions & {
  defaults?: Partial<CollaborationDefaults>
  additionalIteration?: { name: string; description?: string }
} = {}): TestEnvironment {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'octoday-collab-'))
  const projectDirectory = join(dir, 'project')
  mkdirSync(projectDirectory, { recursive: true })
  const store = new Store(join(dir, 'data', 'workbench.sqlite'))
  const preferences: Preferences = { ...defaultPreferences, dataDirectory: store.dataDirectory }
  const project = store.saveConfig('projects', {
    name: '协作验证项目', directory: projectDirectory, description: '内部项目背景不应对外公开', testCommand: null,
  })
  const iteration = store.saveConfig('iterations', {
    projectId: project.id, name: '集卡活动', description: '对外说明：奖励展示调整', active: true,
  })
  store.saveConfig('engines', { name: '验证执行器', provider: 'cursor', executable: '', model: '', mode: 'agent' }, 'verify-engine')
  store.saveConfig('instructions', {
    name: 'verify-fix', description: '验证指令', body: '按验证流程处理：{{input}}', scope: 'global', enabled: true,
  }, 'verify-instruction')
  const clock = { value: Date.now(), advance(ms: number) { this.value += ms; return this.value } }
  const service = new CollaborationService(store, { ...options, now: () => clock.value })
  service.openIteration(iteration.id, '集卡活动', '对外说明：奖励展示调整')
  if (options.additionalIteration) {
    store.saveConfig('iterations', {
      projectId: project.id, name: options.additionalIteration.name, description: options.additionalIteration.description ?? '第二迭代', active: false,
    }, 'iteration-two')
    service.openIteration('iteration-two')
  }
  return {
    dir, projectDirectory, store, service, preferences, project, iterationId: iteration.id, engineId: 'verify-engine', clock,
    cleanup() {
      try { store.close() } catch {}
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
    },
  }
}

export function createGuest(service: CollaborationService, iterationId: string, options: {
  name?: string; temporary?: boolean; kind?: CollaborationInviteKind; guestId?: string; ip?: string
} = {}) {
  const invitation = service.createInvitation({ iterationId, kind: options.kind ?? 'invite', guestId: options.guestId })
  const redeemed = service.redeemInvitation(invitation.token, {
    name: options.name ?? '协作者甲', temporary: options.temporary ?? false, ip: options.ip ?? '10.0.0.10',
  })
  return { invitation, ...redeemed }
}

export async function solidPng(width = 8, height = 4) {
  return sharp({ create: { width, height, channels: 4, background: { r: 220, g: 40, b: 40, alpha: 1 } } }).png().toBuffer()
}

export async function solidJpeg(width = 8, height = 4) {
  return sharp({ create: { width, height, channels: 4, background: { r: 40, g: 160, b: 60, alpha: 1 } } }).jpeg().toBuffer()
}

export async function solidWebp(width = 8, height = 4) {
  return sharp({ create: { width, height, channels: 4, background: { r: 40, g: 80, b: 220, alpha: 1 } } }).webp().toBuffer()
}

export type HttpResponse = {
  status: number
  headers: IncomingHttpHeaders
  body: Buffer
  text: string
  json<T = unknown>(): T
  cookies: Record<string, string>
  rawCookies: string[]
}

export function parseSetCookies(headers: IncomingHttpHeaders) {
  const list = headers['set-cookie']
  const rawCookies = Array.isArray(list) ? list : list ? [list] : []
  const cookies: Record<string, string> = {}
  for (const cookie of rawCookies) {
    const first = cookie.split(';')[0] ?? ''
    const index = first.indexOf('=')
    if (index > 0) cookies[first.slice(0, index).trim()] = decodeURIComponent(first.slice(index + 1).trim())
  }
  return { cookies, rawCookies }
}

export function httpsRequest(options: {
  port: number
  path: string
  method?: string
  hostHeader: string
  servername?: string
  connectHost?: string
  ca: string
  headers?: Record<string, string | number>
  body?: string | Buffer
  rejectUnauthorized?: boolean
}): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const request = nodeHttpsRequest({
      host: options.connectHost ?? '127.0.0.1',
      port: options.port,
      path: options.path,
      method: options.method ?? 'GET',
      servername: options.servername,
      ca: options.ca,
      rejectUnauthorized: options.rejectUnauthorized ?? true,
      headers: { Host: options.hostHeader, ...(options.headers ?? {}) },
    }, response => {
      const chunks: Buffer[] = []
      response.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
      response.on('end', () => {
        const body = Buffer.concat(chunks)
        const parsed = parseSetCookies(response.headers)
        resolve({
          status: response.statusCode ?? 0, headers: response.headers, body, text: body.toString('utf8'),
          json<T = unknown>() { return JSON.parse(body.toString('utf8')) as T },
          cookies: parsed.cookies, rawCookies: parsed.rawCookies,
        })
      })
    })
    request.on('error', reject)
    if (options.body !== undefined) request.write(options.body)
    request.end()
  })
}


export function cookieHeader(cookies: Record<string, string | undefined>) {
  return Object.entries(cookies).filter(([, value]) => value !== undefined).map(([name, value]) => `${name}=${value}`).join('; ')
}
