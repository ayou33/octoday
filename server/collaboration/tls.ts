import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { join } from 'node:path'

const OID = {
  commonName: '2.5.4.3',
  organization: '2.5.4.10',
  sha256WithRSA: '1.2.840.113549.1.1.11',
  basicConstraints: '2.5.29.19',
  keyUsage: '2.5.29.15',
  subjectAltName: '2.5.29.17',
  extendedKeyUsage: '2.5.29.37',
  serverAuth: '1.3.6.1.5.5.7.3.1',
} as const

function derLength(length: number) {
  if (length < 0x80) return Buffer.from([length])
  const bytes: number[] = []
  for (let value = length; value > 0; value = Math.floor(value / 256)) bytes.unshift(value & 0xff)
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function der(tag: number, content: Buffer | readonly Buffer[] | string) {
  const body = typeof content === 'string' ? Buffer.from(content, 'utf8')
    : Array.isArray(content) ? Buffer.concat(content as Buffer[]) : content as Buffer
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body])
}

function seq(...items: Buffer[]) { return der(0x30, items) }
function set(...items: Buffer[]) { return der(0x31, items) }
function octetString(value: Buffer) { return der(0x04, value) }
function utf8String(value: string) { return der(0x0c, Buffer.from(value, 'utf8')) }
function asciiString(tag: number, value: string) { return der(tag, Buffer.from(value, 'ascii')) }
function boolean(value: boolean) { return der(0x01, Buffer.from([value ? 0xff : 0x00])) }
function nullValue() { return Buffer.from([0x05, 0x00]) }
function bitString(value: Buffer, unusedBits = 0) { return der(0x03, Buffer.concat([Buffer.from([unusedBits]), value])) }
function integerBuffer(value: Buffer) {
  let bytes = value
  while (bytes.length > 1 && bytes[0] === 0 && (bytes[1]! & 0x80) === 0) bytes = bytes.subarray(1)
  if (bytes.length === 0) bytes = Buffer.from([0])
  return bytes[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes
}
function integer(value: number | Buffer) {
  if (Buffer.isBuffer(value)) return der(0x02, integerBuffer(value))
  if (!Number.isInteger(value) || value < 0) throw new Error('ASN.1 integer invalid')
  const bytes: number[] = []
  let remaining = value
  do { bytes.unshift(remaining & 0xff); remaining = Math.floor(remaining / 256) } while (remaining > 0)
  return der(0x02, integerBuffer(Buffer.from(bytes)))
}

function oid(value: string) {
  const parts = value.split('.').map(Number)
  if (parts.length < 2 || parts.some(part => !Number.isInteger(part) || part < 0)) throw new Error('OID invalid')
  const bytes = [40 * parts[0]! + parts[1]!]
  for (const arc of parts.slice(2)) {
    if (arc < 128) { bytes.push(arc); continue }
    const chunks: number[] = []
    let remaining = arc
    chunks.unshift(remaining & 0x7f)
    remaining = Math.floor(remaining / 128)
    while (remaining > 0) {
      chunks.unshift((remaining & 0x7f) | 0x80)
      remaining = Math.floor(remaining / 128)
    }
    bytes.push(...chunks)
  }
  return der(0x06, Buffer.from(bytes))
}

function encodeTime(date: Date) {
  const year = date.getUTCFullYear()
  const pad = (value: number) => String(value).padStart(2, '0')
  const month = pad(date.getUTCMonth() + 1)
  const day = pad(date.getUTCDate())
  const hours = pad(date.getUTCHours())
  const minutes = pad(date.getUTCMinutes())
  const seconds = pad(date.getUTCSeconds())
  if (year >= 1950 && year <= 2049) return asciiString(0x17, `${pad(year % 100)}${month}${day}${hours}${minutes}${seconds}Z`)
  return asciiString(0x18, `${String(year).padStart(4, '0')}${month}${day}${hours}${minutes}${seconds}Z`)
}

function name(commonName: string, organization = 'OctoDay') {
  return seq(
    set(seq(oid(OID.organization), utf8String(organization))),
    set(seq(oid(OID.commonName), utf8String(commonName))),
  )
}

function generalNameDns(hostname: string) {
  return asciiString(0x82, hostname)
}

function generalNameIp(ip: string) {
  const family = isIP(ip)
  if (family === 4) return der(0x87, Buffer.from(ip.split('.').map(Number)))
  if (family === 6) {
    const expanded = expandIpv6(ip)
    const bytes = Buffer.alloc(16)
    expanded.forEach((value, index) => { bytes.writeUInt16BE(value, index * 2) })
    return der(0x87, bytes)
  }
  throw new Error(`无效 IP 地址：${ip}`)
}

function expandIpv6(ip: string) {
  const [main, tail] = ip.split('::')
  const left = main ? main.split(':') : []
  const right = tail === undefined ? [] : tail ? tail.split(':') : []
  const zeros = tail === undefined ? 0 : 8 - left.length - right.length
  const parts = [...left, ...Array.from({ length: Math.max(0, zeros) }, () => '0'), ...right]
  if (parts.length !== 8) throw new Error(`无效 IPv6 地址：${ip}`)
  return parts.map(part => Number.parseInt(part || '0', 16))
}

function subjectAltName(dnsNames: readonly string[], ipAddresses: readonly string[]) {
  const names = [
    ...dnsNames.map(generalNameDns),
    ...ipAddresses.map(generalNameIp),
  ]
  return der(0x30, names)
}

function extension(extensionOid: string, value: Buffer, critical = false) {
  return seq(oid(extensionOid), ...(critical ? [boolean(true)] : []), octetString(value))
}

function keyUsage(byte: number, unusedBits: number) {
  return bitString(Buffer.from([byte]), unusedBits)
}

function signatureAlgorithm() {
  return seq(oid(OID.sha256WithRSA), nullValue())
}

function publicKeyInfo(publicKey: KeyObject) {
  return publicKey.export({ type: 'spki', format: 'der' }) as Buffer
}

function generateRsaKeyPair() {
  return generateKeyPairSync('rsa', { modulusLength: 2048, publicExponent: 0x10001 })
}

function signCertificate(tbs: Buffer, privateKey: KeyObject) {
  const signature = sign('sha256', tbs, privateKey)
  return seq(tbs, signatureAlgorithm(), bitString(signature))
}

export type CertificateAuthority = {
  certPem: string
  keyPem: string
  commonName: string
  certificate: X509Certificate
}

export type IssuedCertificate = {
  certPem: string
  keyPem: string
  certificate: X509Certificate
  fingerprint256: string
}

export type CertificateSubject = {
  commonName: string
  dnsNames?: readonly string[]
  ipAddresses?: readonly string[]
  organization?: string
  notBefore?: Date
  notAfter?: Date
}

function keyPem(privateKey: KeyObject) {
  return privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
}

export function certificateFingerprint(certPem: string) {
  return new X509Certificate(certPem).fingerprint256
}

export function certificateCovers(certPem: string, addresses: { dnsNames?: readonly string[]; ipAddresses?: readonly string[] }) {
  const cert = new X509Certificate(certPem)
  const missing: string[] = []
  for (const hostname of addresses.dnsNames ?? []) {
    if (!cert.checkHost(hostname)) missing.push(hostname)
  }
  for (const ip of addresses.ipAddresses ?? []) {
    if (!cert.checkIP(ip)) missing.push(ip)
  }
  return { ok: missing.length === 0, missing }
}

export function validateCertificateKeyPair(certPem: string, privateKeyPem: string) {
  const cert = new X509Certificate(certPem)
  const key = createPrivateKey(privateKeyPem)
  const certPublic = cert.publicKey.export({ type: 'spki', format: 'der' })
  const keyPublic = createPublicKey(key).export({ type: 'spki', format: 'der' })
  if (!Buffer.from(certPublic).equals(Buffer.from(keyPublic))) throw new Error('证书与私钥不匹配')
  return cert
}

export function createLocalCa(options: { commonName?: string; organization?: string; now?: Date; years?: number } = {}): CertificateAuthority {
  const now = options.now ?? new Date()
  const notAfter = new Date(now.getTime())
  notAfter.setUTCFullYear(notAfter.getUTCFullYear() + (options.years ?? 10))
  const commonName = options.commonName ?? 'OctoDay Local Collaboration CA'
  const organization = options.organization ?? 'OctoDay'
  const { publicKey, privateKey } = generateRsaKeyPair()
  const serial = randomBytes(16)
  serial[0] = (serial[0]! & 0x7f) || 1
  const tbs = seq(
    der(0xa0, integer(2)),
    integer(serial),
    signatureAlgorithm(),
    name(commonName, organization),
    seq(encodeTime(new Date(now.getTime() - 5 * 60_000)), encodeTime(notAfter)),
    name(commonName, organization),
    publicKeyInfo(publicKey),
    der(0xa3, seq(
      extension(OID.basicConstraints, seq(boolean(true)), true),
      extension(OID.keyUsage, keyUsage(0b00000110, 1), true),
    )),
  )
  const certDer = signCertificate(tbs, privateKey)
  const certPem = derToPem(certDer, 'CERTIFICATE')
  return {
    certPem,
    keyPem: keyPem(privateKey),
    commonName,
    certificate: new X509Certificate(certPem),
  }
}

export function issueServiceCertificate(ca: CertificateAuthority, subject: CertificateSubject, options: { now?: Date; days?: number } = {}): IssuedCertificate {
  const now = options.now ?? new Date()
  const notBefore = new Date((subject.notBefore ?? now).getTime() - 5 * 60_000)
  const notAfter = subject.notAfter ?? new Date(now.getTime() + (options.days ?? 365) * 24 * 60 * 60 * 1000)
  const dnsNames = [...new Set(subject.dnsNames ?? [])].filter(Boolean)
  const ipAddresses = [...new Set(subject.ipAddresses ?? [])].filter(Boolean)
  if (!dnsNames.length && !ipAddresses.length) throw new Error('服务证书至少需要一个主机名或 IP 地址')
  const { publicKey, privateKey } = generateRsaKeyPair()
  const serial = randomBytes(16)
  serial[0] = (serial[0]! & 0x7f) || 1
  const tbs = seq(
    der(0xa0, integer(2)),
    integer(serial),
    signatureAlgorithm(),
    name(ca.commonName),
    seq(encodeTime(notBefore), encodeTime(notAfter)),
    name(subject.commonName, subject.organization ?? 'OctoDay'),
    publicKeyInfo(publicKey),
    der(0xa3, seq(
      extension(OID.subjectAltName, subjectAltName(dnsNames, ipAddresses)),
      extension(OID.basicConstraints, seq(), true),
      extension(OID.keyUsage, keyUsage(0b10100000, 5), true),
      extension(OID.extendedKeyUsage, seq(oid(OID.serverAuth))),
    )),
  )
  const caKey = createPrivateKey(ca.keyPem)
  const certDer = signCertificate(tbs, caKey)
  const certPem = derToPem(certDer, 'CERTIFICATE')
  return {
    certPem,
    keyPem: keyPem(privateKey),
    certificate: new X509Certificate(certPem),
    fingerprint256: new X509Certificate(certPem).fingerprint256,
  }
}

function derToPem(der: Buffer, label: string) {
  const base64 = der.toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '')
  return `-----BEGIN ${label}-----\n${base64}\n-----END ${label}-----\n`
}

export type CollaboratorTlsMaterial = {
  caCertPem: string
  caKeyPem: string
  certPem: string
  keyPem: string
  fingerprint256: string
  caFingerprint256: string
  createdCa: boolean
  reissued: boolean
  coverage: { ok: boolean; missing: string[] }
}

function writeProtected(file: string, content: string, mode: number) {
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`
  try {
    writeFileSync(temporary, content, { mode })
    try { chmodSync(temporary, mode) } catch {}
    renameSync(temporary, file)
  } finally { rmSync(temporary, { force: true }) }
}

export function tlsDirectory(dataDirectory: string) {
  return join(dataDirectory, 'collaboration', 'tls')
}

export function loadOrCreateServiceTls(options: {
  dataDirectory: string
  dnsNames: readonly string[]
  ipAddresses: readonly string[]
  reissue?:boolean
  custom?: { certPem: string; keyPem: string }
  now?: Date
}): CollaboratorTlsMaterial {
  const directory = tlsDirectory(options.dataDirectory)
  const files = {
    caCert: join(directory, 'ca.crt'), caKey: join(directory, 'ca.key'),
    cert: join(directory, 'service.crt'), key: join(directory, 'service.key'),
  }
  mkdirSync(directory, { recursive: true })
  const addresses = { dnsNames: options.dnsNames, ipAddresses: options.ipAddresses }
  if (options.custom) {
    validateCertificateKeyPair(options.custom.certPem, options.custom.keyPem)
    const coverage = certificateCovers(options.custom.certPem, addresses)
    writeProtected(files.cert, options.custom.certPem, 0o644)
    writeProtected(files.key, options.custom.keyPem, 0o600)
    const caCert = existsSync(files.caCert) ? readFileSync(files.caCert, 'utf8') : ''
    const caKey = existsSync(files.caKey) ? readFileSync(files.caKey, 'utf8') : ''
    return {
      caCertPem: caCert, caKeyPem: caKey, certPem: options.custom.certPem, keyPem: options.custom.keyPem,
      fingerprint256: certificateFingerprint(options.custom.certPem), caFingerprint256: caCert ? certificateFingerprint(caCert) : '',
      createdCa: false, reissued: false, coverage,
    }
  }
  let createdCa = false
  let ca: CertificateAuthority
  if (existsSync(files.caCert) && existsSync(files.caKey)) {
    const certPem = readFileSync(files.caCert, 'utf8')
    const keyPemValue = readFileSync(files.caKey, 'utf8')
    const cert = validateCertificateKeyPair(certPem, keyPemValue)
    const commonName = cert.subject.split('\n').find(line => line.startsWith('CN='))?.slice(3) ?? 'OctoDay Local Collaboration CA'
    ca = { certPem, keyPem: keyPemValue, commonName, certificate: cert }
  } else {
    ca = createLocalCa({ now: options.now })
    writeProtected(files.caCert, ca.certPem, 0o644)
    writeProtected(files.caKey, ca.keyPem, 0o600)
    createdCa = true
  }
  let reissued = false
  let serviceCertPem: string | undefined
  let serviceKeyPem: string | undefined
  if (!options.reissue && existsSync(files.cert) && existsSync(files.key)) {
    try {
      serviceCertPem = readFileSync(files.cert, 'utf8')
      serviceKeyPem = readFileSync(files.key, 'utf8')
      validateCertificateKeyPair(serviceCertPem, serviceKeyPem)
      const current = new X509Certificate(serviceCertPem)
      const covers = certificateCovers(serviceCertPem, addresses)
      const validWindow = new Date(current.validFrom) <= new Date() && new Date(current.validTo).getTime() > Date.now()+30*86400000
      const issuedByCa = current.checkIssued(ca.certificate)
      if (!covers.ok || !validWindow || !issuedByCa) serviceCertPem = undefined
    } catch { serviceCertPem = undefined }
  }
  if (!serviceCertPem || !serviceKeyPem) {
    const commonName = options.dnsNames[0] ?? options.ipAddresses[0] ?? 'OctoDay Collaboration'
    const issued = issueServiceCertificate(ca, {
      commonName,
      dnsNames: options.dnsNames,
      ipAddresses: options.ipAddresses,
      organization: 'OctoDay',
    }, { now: options.now })
    serviceCertPem = issued.certPem
    serviceKeyPem = issued.keyPem
    writeProtected(files.cert, serviceCertPem, 0o644)
    writeProtected(files.key, serviceKeyPem, 0o600)
    reissued = true
  }
  const coverage = certificateCovers(serviceCertPem, addresses)
  return {
    caCertPem: ca.certPem,
    caKeyPem: ca.keyPem,
    certPem: serviceCertPem,
    keyPem: serviceKeyPem!,
    fingerprint256: certificateFingerprint(serviceCertPem),
    caFingerprint256: certificateFingerprint(ca.certPem),
    createdCa,
    reissued,
    coverage,
  }
}

export function tlsMaterialHash(material: Pick<CollaboratorTlsMaterial, 'certPem'>) {
  return createHash('sha256').update(material.certPem).digest('hex')
}
