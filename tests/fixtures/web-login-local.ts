// Only loaded in the isolated test service. Route the synthetic public host to the loopback TLS fixture.
import dns from 'node:dns/promises'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'

const lookup = dns.lookup
const request = https.request
Object.assign(dns, {
  lookup: (name: string, options: object) => name === 'login.example.test'
    ? Promise.resolve([{ address: '93.184.216.34', family: 4 }]) : lookup(name, options),
})
Object.assign(https, {
  request(url: URL, options: https.RequestOptions, callback: Parameters<typeof request>[2]) {
    if (url.hostname === 'login.example.test') {
      return request(url, { ...options, lookup: (_host, _opts, done) => done(null, '127.0.0.1', 4) }, callback)
    }
    return request(url, options, callback)
  },
})
syncBuiltinESMExports()
