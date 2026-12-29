import ipaddr from 'ipaddr.js'
import type { RuleProviders } from './rules.ts'

type Dict = Record<string, unknown>
export type ImportedDns = {
  sing: boolean
  config: Dict
  targets: string[]
  direct: boolean
  omitted: string[]
}
const object = (v: unknown): v is Dict => !!v && typeof v === 'object' && !Array.isArray(v)
const list = (v: unknown) => (Array.isArray(v) ? v : [v])
const ip = (v: unknown): v is string =>
  typeof v === 'string' && (ipaddr.IPv4.isValidFourPartDecimal(v) || ipaddr.IPv6.isValid(v))

// 仅接收 DNS 子树。DNS 上游的 server_port 属于远端地址，不能当成本机监听端口丢弃。
export function captureDns(
  raw: unknown,
  sing: boolean,
  targets: string[],
  direct: boolean,
): ImportedDns | undefined {
  if (!object(raw)) return
  const config = { ...raw }
  const omitted: string[] = []
  for (const key of [
    'listen',
    'listen_port',
    'listen-port',
    'port',
    'external-controller',
    'external_controller',
  ]) {
    if (Object.hasOwn(config, key)) {
      delete config[key]
      omitted.push('dns.' + key + ' 属于监听或控制设置，已跳过')
    }
  }
  return { config, sing, targets, direct, omitted }
}

function references(dns: ImportedDns, names: string[], providers: RuleProviders, sets: Set<string>) {
  const live = new Set(names)
  const issues = new Set<string>()
  const missing = (path: string, target: string) =>
    issues.add(path + ' 引用的目标「' + target + '」不存在或已改名')
  if (!dns.sing) {
    // Mihomo 中裸片段也可表示接口，只有原配置中存在的代理名称才按引用检查。
    const known = new Set(dns.targets)
    for (const key of ['nameserver-policy', 'proxy-server-nameserver-policy']) {
      const policy = dns.config[key]
      if (!object(policy)) continue
      for (const selector of Object.keys(policy)) {
        if (!selector.startsWith('rule-set:')) continue
        for (const tag of selector
          .slice(9)
          .split(',')
          .map((s) => s.trim())) {
          if (!Object.hasOwn(providers, tag) || !providers[tag]) missing('dns.' + key + '.' + selector, tag)
          else sets.add(tag)
        }
      }
    }
    function inspect(value: unknown, path: string) {
      if (Array.isArray(value)) value.forEach((item, i) => inspect(item, path + '[' + i + ']'))
      else if (object(value)) for (const [k, v] of Object.entries(value)) inspect(v, path + '.' + k)
      else if (typeof value === 'string' && value.includes('#')) {
        for (const item of value.slice(value.indexOf('#') + 1).split('&')) {
          if (!item || item.includes('=')) continue
          let name = item
          try {
            name = decodeURIComponent(item)
          } catch {
            /* 保留字面名称 */
          }
          if (!['RULES', 'DIRECT', 'REJECT'].includes(name) && known.has(name) && !live.has(name))
            missing(path, name)
        }
      }
    }
    for (const k of [
      'nameserver',
      'fallback',
      'default-nameserver',
      'proxy-server-nameserver',
      'direct-nameserver',
      'nameserver-policy',
      'proxy-server-nameserver-policy',
    ])
      inspect(dns.config[k], 'dns.' + k)
  } else {
    if (dns.direct) live.add('DIRECT')
    const servers = new Set<string>()
    for (const s of list(dns.config.servers)) if (object(s) && typeof s.tag === 'string') servers.add(s.tag)
    function check(value: unknown, path: string, available: Set<string>, any = false) {
      list(value).forEach((v, i) => {
        if (typeof v === 'string' && v && !(any && v === 'any') && !available.has(v))
          missing(path + (Array.isArray(value) ? '[' + i + ']' : ''), v)
      })
    }
    function rules(value: unknown, path: string) {
      list(value).forEach((r, i) => {
        if (!object(r)) return
        const field = path + '[' + i + ']'
        check(r.outbound, field + '.outbound', live, true)
        check(r.server, field + '.server', servers)
        // 目前不导入入站和 Sing-box 外部规则集，不能输出指向已省略对象的 DNS 条件。
        check(r.inbound, field + '.inbound', new Set())
        check(r.rule_set, field + '.rule_set', new Set())
        if (r.rules) rules(r.rules, field + '.rules')
      })
    }
    check(dns.config.final, 'dns.final', servers)
    rules(dns.config.rules, 'dns.rules')
    list(dns.config.servers).forEach((s, i) => {
      if (!object(s)) return
      const path = 'dns.servers[' + i + ']'
      check(s.detour, path + '.detour', live)
      check(s.address_resolver, path + '.address_resolver', servers)
      if (object(s.domain_resolver))
        check(s.domain_resolver.server, path + '.domain_resolver.server', servers)
      else check(s.domain_resolver, path + '.domain_resolver', servers)
    })
  }
  return [...issues].join('；')
}

// 仅转换已验证的无附加参数、默认端口 UDP 地址，避免把加密、分流或中转 DNS 降级成普通 DNS。
function convert(dns: ImportedDns, notes: string[]): Dict | undefined {
  const { config: c, sing } = dns
  const skip = (why: string) => {
    notes.push('跨格式跳过 DNS · ' + why)
    return undefined
  }
  const allowed = sing ? ['servers', 'strategy'] : ['enable', 'nameserver', 'ipv6']
  const extra = Object.keys(c).filter((k) => !allowed.includes(k))
  if (extra.length) return skip(extra.map((k) => 'dns.' + k).join('、') + ' 没有已验证的等价映射')
  if (!sing) {
    if (c.enable !== true) return skip('dns.enable 未明确启用')
    if (!Array.isArray(c.nameserver) || !c.nameserver.length || !c.nameserver.every(ip))
      return skip('dns.nameserver 仅支持纯 IP，无法等价转换协议、端口或代理参数')
    if (c.ipv6 !== undefined && typeof c.ipv6 !== 'boolean') return skip('dns.ipv6 不是布尔值')
    return {
      servers: c.nameserver.map((server, i) => ({ type: 'udp', tag: 'dns-' + (i + 1), server })),
      ...(c.ipv6 === false ? { strategy: 'ipv4_only' } : {}),
    }
  }
  if (c.strategy !== undefined && c.strategy !== 'ipv4_only' && c.strategy !== '')
    return skip('dns.strategy 无等价解析策略')
  if (!Array.isArray(c.servers) || !c.servers.length) return skip('dns.servers 为空')
  const nameserver: string[] = []
  for (const [i, s] of c.servers.entries()) {
    const key = 'dns.servers[' + i + ']'
    if (!object(s)) return skip(key + ' 不是支持的 UDP 服务器')
    const unsupported = Object.keys(s).filter(
      (k) => !['type', 'tag', 'server', 'server_port', 'address'].includes(k),
    )
    if (unsupported.length) return skip(unsupported.map((k) => key + '.' + k).join('、') + ' 无等价映射')
    if (s.type === 'udp' && ip(s.server) && s.address === undefined && (s.server_port ?? 53) === 53)
      nameserver.push(s.server)
    else if (ip(s.address) && s.type === undefined && s.server === undefined && s.server_port === undefined)
      nameserver.push(s.address)
    else return skip(key + ' 仅支持默认端口的纯 IP UDP 服务器')
  }
  return { enable: true, nameserver, ipv6: c.strategy !== 'ipv4_only' }
}

export function dnsOutput(dns: ImportedDns, sing: boolean, names: string[], providers: RuleProviders) {
  const notes = [...dns.omitted]
  const sets = new Set<string>()
  if (sing !== dns.sing) {
    const config = convert(dns, notes)
    if (config) notes.push('跨格式仅转换普通 UDP DNS 及可映射的解析策略')
    return { config, notes, issue: '', direct: false, sets }
  }
  const issue = references(dns, names, providers, sets)
  return { config: dns.config, notes, issue, direct: sing && dns.direct, sets }
}
