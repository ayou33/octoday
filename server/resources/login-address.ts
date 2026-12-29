import { lookup } from 'node:dns/promises'
import { get } from 'node:https'
import { isIPv4 } from 'node:net'
import ipaddr from 'ipaddr.js'
import { parse } from 'tldts'
import { HttpError } from '../errors.ts'

const fakeRange = ipaddr.IPv4.parseCIDR('198.18.0.0/15')
const publicAddress = (address: string) => ipaddr.process(address).range() === 'unicast'

// Bootstrap without system DNS. Never forward website headers or follow resolver redirects.
async function publicRecords(host: string, signal: AbortSignal): Promise<string[]> {
  const servername = 'cloudflare-dns.com'
  const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    get({
      hostname: '1.1.1.1', servername, agent: false, signal,
      headers: { Host: servername, Accept: 'application/dns-json' },
      path: '/dns-query?type=A&name=' + encodeURIComponent(host),
    }, resolve).on('error', reject)
  })
  try {
    if (response.statusCode !== 200) throw new Error()
    let body = ''
    for await (const chunk of response) {
      body += chunk
      if (body.length > 65536) throw new Error()
    }
    const result = JSON.parse(body)
    if (result.Status !== 0 || result.TC || result.Question?.length !== 1 ||
      result.Question[0].type !== 1 || result.Question[0].name.replace(/\.$/, '') !== host.replace(/\.$/, '')) throw new Error()
    return result.Answer.filter((record: { type: number }) => record.type === 1)
      .map((record: { data: string }) => record.data)
  } finally { response.destroy() }
}

export async function loginAddress(host: string, signal: AbortSignal, resolve = publicRecords,
  system = (name: string) => lookup(name, { all: true })) {
  const addresses = await system(host).catch(() => [])
  signal.throwIfAborted()
  if (!addresses.length) throw HttpError.coded(502, 'web_login_dns')
  if (addresses.every(item => publicAddress(item.address))) return addresses[0]
  const domain = parse(host)
  if (!domain.isIcann || !domain.domain || !addresses.every(({ address }) =>
    isIPv4(address) && ipaddr.IPv4.parse(address).match(fakeRange))) {
    throw HttpError.coded(502, 'web_login_address')
  }
  const records = await resolve(host, signal).catch(() => [])
  signal.throwIfAborted()
  if (!records.length || !records.every(address => isIPv4(address) && publicAddress(address))) {
    throw HttpError.coded(502, 'web_login_proxy')
  }
  return { address: records[0], family: 4 }
}
