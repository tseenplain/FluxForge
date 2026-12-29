import { parseDocument, isScalar, stringify } from 'yaml'
import { extensionFields, globalOptions, type Globals } from './options.ts'
import { dnsOutput, type ImportedDns } from './importedDns.ts'
import { encodeGroups, groupIssue, nodeNames, type Group } from './groups.ts'
import {
  formatRuleIssue,
  referencedSets,
  ruleIssue,
  ruleLine,
  singRoute,
  type Rule,
  type RuleProviders,
} from './rules.ts'

export const limit = 1024 * 1024
export const formats = ['Clash / Mihomo', 'Sing-box']
type Dict = Record<string, unknown>
const protocols = ['ss', 'vmess', 'vless', 'trojan', 'http', 'socks5', 'anytls', 'tuic', 'direct'] as const
const uuidPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
type Tuic = {
  uuid: string
  alpn?: string[]
  congestion?: string
  relay?: string
  disableSni?: boolean
  reduceRtt?: boolean
}
export type Profile = {
  type: (typeof protocols)[number]
  tuic?: Tuic
  dialer?: string
  skipCertVerify?: boolean
  flow?: string
  udp?: boolean
  fingerprint?: string
  packetEncoding?: string
  reality?: { publicKey: string; shortId: string }
  username?: string
  name: string
  server: string
  port: number
  credential: string
  cipher: string
  tls: boolean
  sni: string
  path: string
  host: string
  headers?: Record<string, string>
  multiplex?: Multiplex
}
export class Invalid extends Error {}
function fail(reason: string): never {
  throw new Invalid(reason)
}
function object(x: unknown): Dict {
  if (!x || typeof x !== 'object' || Array.isArray(x)) fail('需要配置对象')
  return x as Dict
}
function allow(d: Dict, keys: string, path = '') {
  const fields = new Set(keys.split(' '))
  const unknown = Object.keys(d).filter((k) => !fields.has(k))
  if (unknown.length) {
    const labels = unknown
      .slice(0, 5)
      .map((k) => (path ? path + '.' : '') + (/^[a-z][a-z0-9_-]{0,39}$/i.test(k) ? k : '[字段名已隐藏]'))
    fail('未支持的配置字段：' + labels.join('、') + (unknown.length > 5 ? ' 等' : ''))
  }
}
function string(x: unknown): string {
  if (x === undefined) return ''
  if (typeof x !== 'string' || /[\x00-\x1f]/.test(x)) fail('字段类型或内容异常')
  return x
}
function decode64(text: string) {
  try {
    const bytes = Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) =>
      c.charCodeAt(0),
    )
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    fail('Base64 内容无效')
  }
}
// Accept a plain HTTP(S) subscription URL or a Base64/Base64URL string containing one.
export function subscriptionAddress(raw: string): string {
  const isURL = (value: string) => {
    if (!/^https?:\/\/\S+$/i.test(value) || value.length > 8000) return false
    try {
      const url = new URL(value)
      return (
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        !!url.hostname &&
        !url.username &&
        !url.password
      )
    } catch {
      return false
    }
  }
  const value = raw.trim()
  if (isURL(value)) return value
  if (value.length <= 16384 && /^[\w+/=\s-]+$/.test(value)) {
    try {
      const decoded = decode64(value).trim()
      if (isURL(decoded)) return decoded
    } catch {
      /* show one clear URL error */
    }
  }
  fail('请输入有效的 HTTP 或 HTTPS 订阅地址，或其 Base64 编码')
}

export type EditField = 'name' | 'server' | 'port' | 'dialer'
export type RowEdit = { name: string; server: string; port: number; dialer?: string; fields?: EditField[] }
export function editProfile(p: Profile, patch: RowEdit): Profile {
  const name = patch.name.trim()
  if (!name || name.length > 128 || /[\x00-\x1f]/.test(name)) fail('请输入有效节点名称（1 至 128 字符）')
  if (p.type === 'direct') return { ...p, name }
  const next = { ...p, name, server: patch.server.trim(), port: patch.port }
  if (patch.dialer !== undefined) {
    if (patch.dialer) next.dialer = patch.dialer
    else delete next.dialer
  }
  return validated(next)
}
function validated(r: Profile): Profile {
  if (!protocols.includes(r.type)) fail('暂不支持此协议')
  if (!Number.isInteger(r.port) || r.port < 1 || r.port > 65535) fail('端口须为 1–65535')
  if (!r.server || /[\s\/?#@]/.test(r.server) || r.server.length > 255) fail('缺少有效的服务器地址')
  if (r.type !== 'http' && r.type !== 'socks5' && !r.credential) fail('缺少身份参数')
  if ((r.type === 'vmess' || r.type === 'vless') && !uuidPattern.test(r.credential)) fail('UUID 格式无效')
  if (r.type === 'vmess' && !['auto', 'aes-128-gcm', 'chacha20-poly1305', 'none', 'zero'].includes(r.cipher))
    fail('不支持此 VMess 配置')
  if (
    r.type === 'ss' &&
    ![
      'aes-128-gcm',
      'aes-256-gcm',
      'chacha20-ietf-poly1305',
      '2022-blake3-aes-128-gcm',
      'aes-256-cfb',
    ].includes(r.cipher)
  )
    fail('不支持此 Shadowsocks 配置')
  if (r.type === 'trojan' && !r.tls) fail('仅支持启用 TLS 的 Trojan')
  if (r.type === 'anytls' && !r.tls) fail('AnyTLS 需要启用 TLS')
  if (r.sni && !r.tls) fail('SNI 需要 TLS')
  if ((r.path && !r.path.startsWith('/')) || (r.host && !r.path)) fail('WebSocket 配置无效')
  if (r.type === 'ss' && (r.path || r.tls)) fail('不支持 Shadowsocks 扩展传输')
  for (const v of Object.values(r))
    if (typeof v === 'string' && (/[\x00-\x1f]/.test(v) || v.length > 4096)) fail('字段含控制字符或过长')
  r.name = r.name.trim() || r.type.toUpperCase() + ' ' + r.server
  return r
}
function transport(network: string, path: string, host: string) {
  if (network && network !== 'tcp' && network !== 'ws') fail('只支持 TCP 或 WebSocket')
  if (network !== 'ws' && (path || host)) fail('不支持 TCP 附加传输参数')
  return { path: network === 'ws' ? path || '/' : '', host }
}

type Multiplex = {
  enabled?: boolean
  protocol?: string
  padding?: boolean
  max_connections?: number
  min_streams?: number
  max_streams?: number
}

function readMux(value: unknown, sing: boolean): Multiplex | undefined {
  if (value === undefined) return
  const opts = object(value)
  const keys = ['enabled', 'protocol', 'padding', 'max_connections', 'min_streams', 'max_streams'] as const
  const inputKey = (key: string) => (sing ? key : key.replaceAll('_', '-'))
  allow(opts, keys.map(inputKey).join(' '), sing ? 'multiplex' : 'smux')
  const out: Multiplex = {}
  for (const key of keys) {
    const v = opts[inputKey(key)]
    if (v === undefined) continue
    if (key === 'protocol') {
      if (typeof v !== 'string' || !['smux', 'yamux', 'h2mux'].includes(v)) fail('不支持的多路复用协议')
      out.protocol = v
    } else if (key === 'enabled' || key === 'padding') {
      if (typeof v !== 'boolean') fail('多路复用开关须为布尔值')
      out[key] = v
    } else {
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) fail('多路复用数量须为非负整数')
      out[key] = v
    }
  }
  if (out.max_streams && (out.min_streams || out.max_connections))
    fail('多路复用的最大流数与连接数或最小流数冲突')
  return out
}

// Keep header values out of preview rows and diagnostics. Preserve original key casing for export.
function readHeaders(value: unknown, splitHost = true) {
  const seen = new Set<string>()
  const extra: [string, string][] = []
  let host = ''
  for (const [key, val] of Object.entries(object(value ?? {}))) {
    const lower = key.toLowerCase()
    if (
      !/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(key) ||
      seen.has(lower) ||
      ['__proto__', 'constructor', 'prototype'].includes(lower)
    )
      fail('请求头名称无效或重复')
    seen.add(lower)
    if (typeof val !== 'string' || /[\x00-\x1f\x7f]/.test(val) || val.length > 8192)
      fail('请求头需为单行文本')
    if (splitHost && lower === 'host') host = val
    else extra.push([key, val])
  }
  return { host, headers: extra.length ? Object.fromEntries(extra) : undefined }
}

type Extra = Pick<Profile, 'udp' | 'flow' | 'fingerprint' | 'reality' | 'packetEncoding'>

// In Mihomo, network is the stream transport. In sing-box it restricts the permitted data protocols.
function readExtra(d: Dict, sing: boolean, type: Profile['type'], tls: boolean): Extra {
  const extra: Extra = {}
  if (sing && d.network !== undefined) {
    if (d.network !== 'tcp') fail('暂不支持仅 UDP 的出站配置')
    extra.udp = false
  } else if (!sing && d.udp !== undefined) {
    if (typeof d.udp !== 'boolean') fail('udp 必须为布尔值')
    extra.udp = d.udp
  }
  if (type !== 'vless') return extra
  if (d.flow !== undefined) {
    extra.flow = string(d.flow)
    if (extra.flow && extra.flow !== 'xtls-rprx-vision') fail('不支持此 flow 设置')
  }
  const encoding = sing ? d.packet_encoding : d['packet-encoding']
  if (encoding !== undefined) {
    extra.packetEncoding = string(encoding)
    if (!['', 'packetaddr', 'xudp'].includes(extra.packetEncoding)) fail('不支持此 UDP 包编码')
  }
  const tlsOptions = sing && d.tls !== undefined ? object(d.tls) : {}
  if (tlsOptions.utls !== undefined) {
    const u = object(tlsOptions.utls)
    allow(u, 'enabled fingerprint', 'tls.utls')
    if (u.enabled !== true || !string(u.fingerprint)) fail('需要启用 utls 并填写 fingerprint')
    extra.fingerprint = string(u.fingerprint)
  } else if (!sing && d['client-fingerprint'] !== undefined) {
    extra.fingerprint = string(d['client-fingerprint'])
  }
  const raw = sing ? tlsOptions.reality : d['reality-opts']
  if (raw !== undefined) {
    const r = object(raw)
    allow(
      r,
      sing ? 'enabled public_key short_id' : 'public-key short-id',
      sing ? 'tls.reality' : 'reality-opts',
    )
    if (sing && r.enabled !== true) fail('需要启用 tls.reality')
    const publicKey = string(sing ? r.public_key : r['public-key'])
    const id = sing ? r.short_id : r['short-id']
    if (!publicKey) fail('缺少 REALITY public-key')
    const shortId = string(id)
    if (!/^[a-f0-9]{0,16}$/i.test(shortId)) fail('short-id 格式无效')
    extra.reality = { publicKey, shortId }
  }
  if ((extra.reality || extra.fingerprint) && !tls) fail('REALITY 或客户端指纹需要 TLS')
  return extra
}
function writeExtra(d: Dict, p: Profile, sing: boolean) {
  if (p.udp !== undefined) {
    if (!sing) d.udp = p.udp
    else if (!p.udp && p.type !== 'http') d.network = 'tcp'
  }
  if (p.type !== 'vless') return
  if (p.flow !== undefined) d.flow = p.flow
  if (p.packetEncoding !== undefined) d[sing ? 'packet_encoding' : 'packet-encoding'] = p.packetEncoding
  if (sing) {
    if (p.fingerprint) object(d.tls).utls = { enabled: true, fingerprint: p.fingerprint }
    if (p.reality)
      object(d.tls).reality = {
        enabled: true,
        public_key: p.reality.publicKey,
        short_id: p.reality.shortId,
      }
  } else {
    if (p.fingerprint) d['client-fingerprint'] = p.fingerprint
    if (p.reality) d['reality-opts'] = { 'public-key': p.reality.publicKey, 'short-id': p.reality.shortId }
  }
}

function readTuic(d: Dict, sing: boolean): Tuic {
  const tls = sing ? object(d.tls) : d
  const uuid = string(d.uuid)
  if (!uuidPattern.test(uuid)) fail('TUIC v5 需要有效的 UUID')
  const alpn = tls.alpn
  if (alpn !== undefined && (!Array.isArray(alpn) || alpn.some((v) => !string(v))))
    fail('TUIC alpn 必须是字符串列表')
  const congestion = string(sing ? d.congestion_control : d['congestion-controller'])
  const relay = string(sing ? d.udp_relay_mode : d['udp-relay-mode'])
  if (congestion && !['cubic', 'bbr', 'new_reno'].includes(congestion)) fail('不支持此 TUIC 拥塞控制')
  if (relay && !['native', 'quic'].includes(relay)) fail('不支持此 TUIC 中继模式')
  const disableSni = sing ? tls.disable_sni : d['disable-sni']
  const reduceRtt = sing ? d.zero_rtt_handshake : d['reduce-rtt']
  if (disableSni !== undefined && typeof disableSni !== 'boolean') fail('TUIC disable-sni 必须为布尔值')
  if (reduceRtt !== undefined && typeof reduceRtt !== 'boolean') fail('TUIC reduce-rtt 必须为布尔值')
  return { uuid, alpn, congestion, relay, disableSni, reduceRtt }
}

function structured(value: unknown, sing: boolean): Profile {
  const d = object(value)
  const rawType = string(d.type).toLowerCase()
  const type = (
    rawType === 'shadowsocks' ? 'ss' : sing && rawType === 'socks' ? 'socks5' : rawType
  ) as Profile['type']
  if (!protocols.includes(type)) fail('暂不支持此协议')
  const name = string(sing ? d.tag : d.name).trim()
  if (type === 'direct') {
    allow(d, sing ? 'type tag' : 'type name')
    if (!name || name.length > 4096) fail('直连策略需要有效名称')
    return {
      type,
      name,
      server: '',
      port: 0,
      credential: '',
      cipher: '',
      tls: false,
      sni: '',
      path: '',
      host: '',
    }
  }
  const vm = type === 'vmess',
    ss = type === 'ss',
    tr = type === 'trojan',
    anytls = type === 'anytls',
    tuic = type === 'tuic',
    http = type === 'http',
    socks = type === 'socks5'
  const supportsCertOption = http || anytls || tr || vm || tuic || type === 'vless'
  if (socks && sing && d.version !== undefined && d.version !== '5' && d.version !== 5)
    fail('只支持 SOCKS5 版本')
  if (socks && d.tls !== undefined && d.tls !== false) fail('当前 SOCKS5 不支持 TLS 扩展')
  const dialer = string(sing ? d.detour : d['dialer-proxy'])
  const server = string(d.server)
  // 部分订阅把十进制端口写成字符串，范围由 validated 统一检查。
  const rawPort = sing ? d.server_port : d.port
  const port = !sing && typeof rawPort === 'string' && /^\d{1,5}$/.test(rawPort) ? Number(rawPort) : rawPort
  if (typeof port !== 'number') fail('端口需为数字')
  const credential = string(vm || type === 'vless' ? d.uuid : d.password)
  if (anytls && !credential) fail('缺少 password')
  const cipher = ss || vm ? string(sing ? (ss ? d.method : d.security) : d.cipher) || (vm ? 'auto' : '') : ''
  const auth = socks
    ? 'username password' + (sing ? ' version' : '')
    : http
      ? 'username password headers'
      : ss
        ? 'password ' + (sing ? 'method' : 'cipher')
        : tr || anytls
          ? 'password'
          : vm
            ? 'uuid ' + (sing ? 'security alter_id' : 'cipher alterId')
            : 'uuid'
  const common = sing
    ? 'type tag server server_port tls '
    : 'type name server port tls sni servername skip-cert-verify '
  const extensions = tuic
    ? sing
      ? 'password congestion_control udp_relay_mode zero_rtt_handshake '
      : 'password alpn congestion-controller udp-relay-mode disable-sni reduce-rtt '
    : http || socks || anytls
      ? ''
      : sing
        ? 'transport multiplex '
        : 'network ws-opts smux '
  const datagram = sing ? (http || anytls ? '' : 'network ') : 'udp '
  const vless =
    type === 'vless'
      ? sing
        ? 'flow packet_encoding '
        : 'flow packet-encoding client-fingerprint reality-opts alterId cipher encryption ip-version '
      : ''
  allow(d, common + extensions + datagram + vless + auth + (sing ? ' detour' : ' dialer-proxy'))
  // 只归一化订阅模板附带的默认值，避免将其他配置误作普通 VLESS。
  if (!sing && type === 'vless') {
    if (d.alterId !== undefined && d.alterId !== 0 && d.alterId !== '0') fail('VLESS 仅兼容 alterId 为 0')
    if (d.cipher !== undefined && d.cipher !== 'auto') fail('VLESS 仅兼容 cipher 为 auto')
    if (d.encryption !== undefined && d.encryption !== 'none') fail('VLESS 仅支持 encryption 为 none')
    if (d['ip-version'] !== undefined && d['ip-version'] !== 'dual') fail('VLESS 仅支持 ip-version 为 dual')
  }
  if (vm && Number((sing ? d.alter_id : d.alterId) ?? 0) !== 0) fail('仅支持 alterId 为 0')
  let tls = false,
    skipCertVerify: unknown,
    sni = '',
    network = '',
    path = '',
    headerData: unknown
  const multiplex = readMux(sing ? d.multiplex : d.smux, sing)
  if (sing) {
    if (d.tls !== undefined) {
      const opts = object(d.tls)
      const tlsExtras =
        (type === 'vless' ? ' utls reality' : tuic ? ' alpn disable_sni' : '') +
        (supportsCertOption ? ' insecure' : '')
      allow(opts, 'enabled server_name' + tlsExtras, 'tls')
      if (typeof opts.enabled !== 'boolean') fail('TLS 状态缺失')
      tls = opts.enabled
      skipCertVerify = opts.insecure
      sni = string(opts.server_name)
    }
    if (d.transport !== undefined) {
      const t = object(d.transport)
      allow(t, 'type path headers', 'transport')
      network = string(t.type)
      path = string(t.path)
      headerData = t.headers
    }
  } else {
    skipCertVerify = d['skip-cert-verify']
    if (d.tls !== undefined && typeof d.tls !== 'boolean') fail('TLS 开关格式无效')
    tls = typeof d.tls === 'boolean' ? d.tls : tr || anytls || tuic
    sni = string(d.sni ?? d.servername)
    network = string(d.network)
    if (network === 'raw' && (vm || type === 'vless')) network = 'tcp'
    const ws = object(d['ws-opts'] ?? {})
    allow(ws, 'path headers', 'ws-opts')
    path = string(ws.path)
    headerData = ws.headers
  }
  if (skipCertVerify !== undefined && typeof skipCertVerify !== 'boolean')
    fail('跳过证书验证的设置须为布尔值')
  // 部分订阅为未启用 TLS 的普通 SS 统一填充该字段，此时没有证书可验证。
  if (ss && !tls && !sing) skipCertVerify = undefined
  if (tuic && !tls) fail('TUIC 需要启用 TLS')
  if (skipCertVerify && !supportsCertOption) fail('此协议不支持跳过证书验证')
  if (skipCertVerify && !tls) fail('跳过证书验证需要启用 TLS')
  const { host, headers } = readHeaders(http ? d.headers : headerData, !http)
  if (!http && headers && network !== 'ws') fail('自定义请求头需要 WebSocket')
  return validated({
    ...readExtra(d, sing, type, tls),
    ...(tuic ? { tuic: readTuic(d, sing) } : {}),
    ...(dialer ? { dialer } : {}),
    ...(skipCertVerify ? { skipCertVerify: true } : {}),
    ...(http || socks ? { username: string(d.username) } : {}),
    ...(multiplex ? { multiplex } : {}),
    ...(headers ? { headers } : {}),
    name,
    server,
    port,
    credential,
    type,
    cipher,
    tls,
    sni,
    ...transport(network, path, host),
  })
}

function parseLink(line: string): Profile {
  const type = line.split('://')[0].toLowerCase() as Profile['type']
  if (type === 'vmess') {
    const v = object(JSON.parse(decode64(line.slice(8))))
    allow(v, 'v ps add port id aid scy net type host path tls sni')
    if (
      Number(v.aid ?? 0) !== 0 ||
      !['none', ''].includes(string(v.type)) ||
      !['tls', 'none', ''].includes(string(v.tls))
    )
      fail('不支持此 VMess 扩展')
    return validated({
      type,
      name: string(v.ps),
      server: string(v.add),
      port: Number(v.port),
      credential: string(v.id),
      cipher: string(v.scy) || 'auto',
      tls: v.tls === 'tls',
      sni: string(v.sni),
      ...transport(string(v.net), string(v.path), string(v.host)),
    })
  }
  if (!['trojan', 'vless', 'ss'].includes(type)) fail('无法识别链接协议')
  let url: URL
  let cipher = '',
    credential = ''
  if (type === 'ss') {
    const [body, ...fragment] = line.slice(5).split('#')
    const data = body.includes('@') ? body : decode64(body)
    const split = data.lastIndexOf('@')
    if (split < 1) fail('Shadowsocks 链接格式无效')
    const encoded = decodeURIComponent(data.slice(0, split))
    const auth = encoded.includes(':') ? encoded : decode64(encoded)
    const colon = auth.indexOf(':')
    if (colon < 1) fail('Shadowsocks 身份字段缺失')
    cipher = auth.slice(0, colon)
    credential = auth.slice(colon + 1)
    url = new URL('ss://' + data.slice(split + 1) + '#' + fragment.join('#'))
  } else {
    url = new URL(line)
    if (url.password) fail('请对身份字段中的特殊字符做 URL 编码')
    credential = decodeURIComponent(url.username)
  }
  const q = Object.fromEntries(url.searchParams)
  if (Object.keys(q).length !== url.searchParams.size) fail('存在重复参数')
  if (url.pathname && url.pathname !== '/') fail('不支持此链接路径')
  allow(
    q,
    type === 'ss'
      ? ''
      : type === 'vless'
        ? 'type encryption security sni path host headerType'
        : 'type security sni path host allowInsecure insecure skip-cert-verify',
  )
  if ((q.encryption && q.encryption !== 'none') || (q.headerType && q.headerType !== 'none'))
    fail('不支持此传输扩展')
  const security = q.security || (type === 'trojan' ? 'tls' : 'none')
  if (!['none', 'tls'].includes(security)) fail('暂不支持此安全配置')
  const flags = [q.allowInsecure, q.insecure, q['skip-cert-verify']].filter((v) => v !== undefined)
  if (flags.length > 1) fail('重复设置跳过证书验证')
  if (flags.length && !/^(0|1|true|false)$/i.test(flags[0])) fail('证书验证选项需为 0、1、true 或 false')
  return validated({
    type,
    ...(/^(1|true)$/i.test(flags[0] ?? '') ? { skipCertVerify: true } : {}),
    name: decodeURIComponent(url.hash.slice(1)),
    server: url.hostname.replace(/^\[|\]$/g, ''),
    port: Number(url.port),
    credential,
    cipher,
    tls: security === 'tls',
    sni: q.sni || '',
    ...transport(q.type || 'tcp', q.path || '', q.host || ''),
  })
}

export type SourceInfo = {
  dns?: unknown
  routing?: unknown
  providers?: RuleProviders
  format: string
  base64: boolean
  groups: unknown[]
  direct: string[]
  extra: boolean
}
export function parseSource(
  raw: string,
  onGroups?: (count: number) => void,
  describe?: (info: SourceInfo) => void,
): Profile[] {
  if (new TextEncoder().encode(raw).length > limit) fail('超过 1 MiB 大小限制')
  let text = raw.trim()
  if (!text) fail('请先填写或导入节点')
  const base64 = /^[\w+/=\s-]+$/.test(text)
  if (base64) text = decode64(text).trim()
  const links = /^[a-z][\w-]*:\/\//im.test(text)
  const info: SourceInfo = { format: '节点链接', base64, groups: [], direct: [], extra: false }
  let entries: unknown[],
    sing = false
  if (links) entries = text.split(/\r?\n/)
  else {
    let doc: Dict
    try {
      if (text.startsWith('{')) doc = object(JSON.parse(text))
      else {
        const yaml = parseDocument(text, { strict: true, logLevel: 'silent' })
        if (yaml.errors.length) fail('无法解析 YAML')
        // Preserve the lexical form of unquoted numeric IDs (e.g. leading zeroes).
        const proxies = yaml.get('proxies')
        if (proxies && typeof proxies === 'object' && 'items' in proxies && Array.isArray(proxies.items)) {
          for (let i = 0; i < Math.min(proxies.items.length, 1000); i++) {
            for (const field of [['reality-opts', 'short-id'], ['username'], ['password']]) {
              const token = yaml.getIn(['proxies', i, ...field], true)
              if (isScalar(token) && typeof token.value === 'number' && token.source !== undefined)
                token.value = token.source
            }
          }
        }
        // Shared membership lists use anchors. Bound expansion even for nested aliases.
        doc = object(yaml.toJS({ maxAliasCount: 100 }))
      }
    } catch {
      fail('无法解析 YAML 或 JSON 配置')
    }
    if (doc.proxies && doc.outbounds) fail('请仅提供一种配置格式')
    sing = !!doc.outbounds
    info.format = formats[sing ? 1 : 0]
    info.routing = sing ? doc.route : doc.rules
    info.dns = doc.dns
    const providers = doc['rule-providers']
    if (!sing && providers && typeof providers === 'object' && !Array.isArray(providers))
      info.providers = Object.fromEntries(
        Object.entries(providers).filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v)),
      )
    info.extra = Object.keys(doc).some(
      (k) =>
        !['proxies', 'proxy-groups', 'outbounds', 'rule-providers', 'dns', sing ? 'route' : 'rules'].includes(
          k,
        ),
    )
    if (Array.isArray(doc['proxy-groups'])) info.groups = doc['proxy-groups']
    else if (describe && doc['proxy-groups'] !== undefined) fail('proxy-groups 应为列表')
    const items = sing ? doc.outbounds : doc.proxies
    if (!Array.isArray(items)) fail('缺少 proxies 或 outbounds 列表')
    entries = items
  }
  let entryCount = 0
  const profiles: Profile[] = []
  const issues = new Map<string, string>()
  for (const [i, item] of entries.entries()) {
    // Group definitions are separate from server entries, even when sing-box stores both in outbounds.
    if (sing && item && typeof item === 'object') {
      const entry = item as Dict
      if (
        ((entry.type === 'direct' && entry.tag === 'DIRECT') ||
          (describe && (entry.type === 'block' || entry.type === 'dns'))) &&
        typeof entry.tag === 'string' &&
        Object.keys(entry).every((k) => ['tag', 'type'].includes(k))
      ) {
        if (entry.type === 'direct') info.direct.push(entry.tag)
        info.extra = true
        continue
      }
      if (
        (entry.type === 'selector' || entry.type === 'urltest') &&
        Array.isArray(entry.outbounds) &&
        entry.server === undefined
      ) {
        info.groups.push(entry)
        continue
      }
    }
    if (links && typeof item === 'string' && (!item.trim() || item.trim().startsWith('#'))) continue
    if (++entryCount > 1000) fail('单个输入最多支持 1000 条记录')
    try {
      profiles.push(links ? parseLink(String(item).trim()) : structured(item, sing))
    } catch (e) {
      const reason = e instanceof Invalid ? e.message : '配置格式有误'
      if (links) fail('第 ' + (i + 1) + ' 行 · ' + reason)
      const rawType = (item as Dict | null)?.type
      const protocol =
        typeof rawType === 'string' &&
        /^(?:ss|ssr|shadowsocks|trojan|vmess|vless|socks[45]?|https?|hy2|hysteria2?|tuic|wireguard|anytls|snell|mieru|naive|direct|reject|block|selector|urltest|dns)$/i.test(
          rawType,
        )
          ? rawType.toLowerCase() + ' · '
          : ''
      const detail = protocol + reason
      if (!issues.has(detail)) issues.set(detail, '第 ' + (i + 1) + ' 项 · ' + detail)
      if (issues.size === 5) break
    }
  }
  if (issues.size) fail([...issues.values()].join('；'))
  if (!profiles.length) fail('未找到节点记录')
  if (info.groups.length) onGroups?.(info.groups.length)
  describe?.(info)
  return profiles
}

export function exportIssue(p: Profile, format: string) {
  if (format === formats[1] && p.type === 'anytls' && p.udp === false)
    return 'Sing-box 无法保留 AnyTLS 的 udp: false，请改用 Mihomo 导出'
  return ''
}

// 中转目标可能是节点或组。组改名时跟随来源名，输出前检查断链和循环。
export function resolveDialers(profiles: Profile[], groups: Group[], names = nodeNames(profiles, groups)) {
  if (!profiles.some((p) => p.dialer)) return []
  const targets = new Map<string, string>()
  const dependencies = new Map<string, string[]>()
  const register = (source: string, name: string) => {
    targets.set(source, targets.has(source) ? '' : name)
  }
  profiles.forEach((p, i) => register(p.name, names[i]))
  for (const g of groups) {
    register(g.origin ?? g.name, g.name)
    dependencies.set(g.name, [...g.children, ...g.members.map((i) => names[i])])
  }
  const resolved = profiles.map((p, i) => {
    if (!p.dialer) return undefined
    const target = p.dialer === 'DIRECT' ? 'DIRECT' : targets.get(p.dialer)
    if (!target) fail('第 ' + (i + 1) + ' 项的中转目标缺失或重名，请检查来源、分组与筛选条件')
    dependencies.set(names[i], [target])
    return target
  })
  const visiting = new Set<string>()
  const done = new Set<string>()
  function visit(name: string) {
    if (done.has(name)) return
    if (visiting.has(name)) fail('中转节点与代理组存在循环引用')
    visiting.add(name)
    dependencies.get(name)?.forEach(visit)
    visiting.delete(name)
    done.add(name)
  }
  names.forEach(visit)
  return resolved
}

// 剪贴板只携带选中的节点，保留中转名称，目标可以位于同一工程的其他输入中。
export function clipboardItems(profiles: Profile[]) {
  return encodeItems(
    profiles,
    formats[0],
    profiles.map((p) => p.name),
    profiles.map((p) => p.dialer),
  )
}

export function serialize(
  profiles: Profile[],
  format: string,
  groups: Group[] = [],
  rules: Rule[] = [],
  providers: RuleProviders = {},
  globals: Globals = {},
  importedDns?: ImportedDns,
  extensions?: Record<string, unknown>,
) {
  const sing = format === formats[1]
  const settings = { ...extensionFields(extensions, format), ...globalOptions(globals, sing) }
  if (!formats.includes(format) || !profiles.length) fail('当前格式或结果无法导出')
  const problem = groupIssue(groups, profiles.length, sing)
  if (problem) fail(problem)
  const active = rules.filter((r) => !r.disabled)
  const names = nodeNames(profiles, groups, !!active.length)
  const dns =
    importedDns && !globals.dns
      ? dnsOutput(importedDns, sing, [...names, ...groups.map((g) => g.name)], providers)
      : undefined
  if (dns?.issue) fail(dns.issue)
  if (dns?.config) settings.dns = dns.config
  const routingError =
    ruleIssue(active, [...groups.map((g) => g.name), ...names]) || formatRuleIssue(active, sing, providers)
  if (routingError) fail(routingError)
  const usedSets = new Set(active.flatMap(referencedSets))
  dns?.sets.forEach((name) => usedSets.add(name))
  const dialers = resolveDialers(profiles, groups, names)
  const items = encodeItems(profiles, format, names, dialers)
  const encoded = encodeGroups(groups, names, sing)
  return sing
    ? JSON.stringify(
        {
          ...settings,
          outbounds: [
            ...items,
            ...(dns?.direct ||
            groups.some((g) => g.children.includes('DIRECT')) ||
            dialers.includes('DIRECT') ||
            active.some((r) => r.target === 'DIRECT')
              ? [{ type: 'direct', tag: 'DIRECT' }]
              : []),
            ...encoded,
          ],
          ...(active.length ? { route: singRoute(active) } : {}),
        },
        null,
        2,
      )
    : stringify(
        {
          ...settings,
          proxies: items,
          ...(groups.length ? { 'proxy-groups': encoded } : {}),
          ...(usedSets.size
            ? { 'rule-providers': Object.fromEntries([...usedSets].map((name) => [name, providers[name]])) }
            : {}),
          ...(active.length ? { rules: active.map(ruleLine) } : {}),
        },
        { lineWidth: 0, defaultStringType: 'QUOTE_DOUBLE', defaultKeyType: 'PLAIN' },
      )
}

function encodeItems(profiles: Profile[], format: string, names: string[], dialers: (string | undefined)[]) {
  const sing = format === formats[1]
  return profiles.map((p, index) => {
    const issue = exportIssue(p, format)
    if (issue) fail(issue)
    const name = names[index]
    if (p.type === 'direct') return sing ? { type: 'direct', tag: name } : { type: 'direct', name }
    const ss = p.type === 'ss',
      vm = p.type === 'vmess',
      tr = p.type === 'trojan'
    const d: Dict = sing
      ? {
          type: ss ? 'shadowsocks' : p.type === 'socks5' ? 'socks' : p.type,
          tag: name,
          server: p.server,
          server_port: p.port,
        }
      : { name, type: p.type, server: p.server, port: p.port }
    if (dialers[index]) d[sing ? 'detour' : 'dialer-proxy'] = dialers[index]
    if (p.type === 'http' || p.type === 'socks5') {
      if (sing && p.type === 'socks5') d.version = '5'
      if (p.username) d.username = p.username
      if (p.credential) d.password = p.credential
      if (p.headers) d.headers = p.headers
      if (!sing && p.type === 'http') d.tls = p.tls
    } else d[vm || p.type === 'vless' ? 'uuid' : 'password'] = p.credential
    if (ss) d[sing ? 'method' : 'cipher'] = p.cipher
    if (vm) {
      d[sing ? 'security' : 'cipher'] = p.cipher
      d[sing ? 'alter_id' : 'alterId'] = 0
    }
    if (p.tls) {
      if (sing)
        d.tls = {
          enabled: true,
          ...(p.sni ? { server_name: p.sni } : {}),
          ...(p.skipCertVerify ? { insecure: true } : {}),
        }
      else {
        if (!tr && p.type !== 'anytls' && !p.tuic) d.tls = true
        if (p.skipCertVerify) d['skip-cert-verify'] = true
        if (p.sni) d[tr || p.type === 'http' || p.type === 'anytls' || p.tuic ? 'sni' : 'servername'] = p.sni
      }
    }
    if (p.tuic) {
      const t = p.tuic
      d.uuid = t.uuid
      const tls = sing ? object(d.tls) : d
      if (t.alpn) tls.alpn = t.alpn
      if (t.disableSni !== undefined) tls[sing ? 'disable_sni' : 'disable-sni'] = t.disableSni
      if (t.reduceRtt !== undefined) d[sing ? 'zero_rtt_handshake' : 'reduce-rtt'] = t.reduceRtt
      if (t.congestion) d[sing ? 'congestion_control' : 'congestion-controller'] = t.congestion
      if (t.relay) d[sing ? 'udp_relay_mode' : 'udp-relay-mode'] = t.relay
    }
    writeExtra(d, p, sing)
    if (p.multiplex) {
      if (sing) d.multiplex = p.multiplex
      else
        d.smux = Object.fromEntries(Object.entries(p.multiplex).map(([k, v]) => [k.replaceAll('_', '-'), v]))
    }
    if (p.path) {
      const headers = { ...(p.host ? { Host: p.host } : {}), ...p.headers }
      const opts = { path: p.path, ...(Object.keys(headers).length ? { headers } : {}) }
      if (sing) d.transport = { type: 'ws', ...opts }
      else {
        d.network = 'ws'
        d['ws-opts'] = opts
      }
    }
    return d
  })
}
