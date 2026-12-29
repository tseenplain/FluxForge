import ipaddr from 'ipaddr.js'

export type Processing = {
  field?: string
  variables?: string
  pattern?: string
  replace?: string
  prefix?: string
  suffix?: string
  ignoreCase?: boolean
  selected?: string[]
  target?: string
  targetKey?: string
  policy?: string
  dnsMode?: string
  servers?: string
  ipv6?: boolean
  port?: number
  lan?: boolean
  level?: string
  mode?: string
}
export type Globals = { dns?: Processing; basic?: Processing }

// 按客户端保存模板的扩展字段，生成器负责的核心字段只能由对应单元产生。
export function extensionFields(extensions: Record<string, unknown> | undefined, format: string) {
  const fields = extensions?.[format]
  if (fields === undefined) return {}
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw Error('扩展配置须为对象')
  const reserved = [
    'proxies',
    'outbounds',
    'proxy-groups',
    'rules',
    'route',
    'rule-providers',
    'dns',
    'log',
    'inbounds',
    'mixed-port',
    'allow-lan',
    'mode',
    'log-level',
    'ipv6',
  ]
  const conflict = Object.keys(fields).filter((k) => reserved.includes(k))
  if (conflict.length) throw Error('请使用对应单元配置 · ' + conflict.join('、'))
  return fields as Record<string, unknown>
}

export function validProcessing(value: Processing) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.entries(value).every(([key, v]) => {
    if (key === 'selected')
      return Array.isArray(v) && v.length <= 1000 && v.every((k) => typeof k === 'string')
    if (key === 'port') return Number.isFinite(v)
    if (['ignoreCase', 'lan', 'ipv6'].includes(key)) return typeof v === 'boolean'
    return (
      [
        'pattern',
        'field',
        'variables',
        'replace',
        'prefix',
        'suffix',
        'target',
        'targetKey',
        'servers',
        'level',
        'mode',
        'policy',
        'dnsMode',
      ].includes(key) &&
      typeof v === 'string' &&
      v.length <= 4096
    )
  })
}

export const defaultDns = '1.1.1.1\n8.8.8.8'
export const levels = ['debug', 'info', 'warning', 'error']
export const modes = ['rule', 'global', 'direct']
export function globalOptions({ dns, basic }: Globals, sing: boolean) {
  const config: Record<string, unknown> = {}
  if (basic) {
    const { port = 7890, lan, mode = 'rule', level = 'info' } = basic
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('混合端口须为 1–65535')
    if (!levels.includes(level) || !modes.includes(mode)) throw Error('基础配置中的模式或日志级别无效')
    if (sing) {
      if (mode !== 'rule') throw Error('Sing-box 基础配置仅支持规则模式')
      if (basic.ipv6) throw Error('全局 IPv6 开关仅支持 Mihomo，请使用 DNS 单元配置解析策略')
      config.log = { level: level === 'warning' ? 'warn' : level }
      config.inbounds = [
        { type: 'mixed', tag: 'mixed-in', listen: lan ? '0.0.0.0' : '127.0.0.1', listen_port: port },
      ]
    } else
      Object.assign(config, {
        'mixed-port': port,
        'allow-lan': !!lan,
        ipv6: !!basic.ipv6,
        mode,
        'log-level': level,
      })
  }
  if (dns) {
    const servers = [
      ...new Set(
        (dns.servers ?? defaultDns)
          .trim()
          .split(/[\s,，]+/)
          .filter(Boolean),
      ),
    ]
    if (!servers.length) throw Error('请填写 DNS 服务器')
    const isIp = (s: string) => ipaddr.IPv4.isValidFourPartDecimal(s) || ipaddr.IPv6.isValid(s)
    const valid = (s: string) => {
      if (isIp(s)) return true
      try {
        const url = new URL(s)
        return (
          !!url.hostname &&
          !url.username &&
          !url.password &&
          ((url.protocol === 'https:' && url.pathname.length > 1) || url.protocol === 'tls:')
        )
      } catch {
        return false
      }
    }
    if (!servers.every(valid)) throw Error('DNS 服务器须为 IP、https:// 或 tls:// 地址')
    if (sing) {
      if (dns.policy?.trim() || dns.dnsMode) throw Error('DNS 增强模式和分域策略仅支持 Mihomo')
      if (!servers.every(isIp)) throw Error('当前 Sing-box DNS 仅支持 IP 地址，请使用 IP 或选择 Mihomo')
      config.dns = {
        servers: servers.map((server, i) => ({ type: 'udp', tag: 'dns-' + (i + 1), server })),
        ...(dns.ipv6 ? {} : { strategy: 'ipv4_only' }),
      }
    } else {
      const policy = new Map<string, string>()
      for (const line of (dns.policy ?? '').split('\n')) {
        if (!line.trim()) continue
        const [match, address, extra] = line.trim().split(/\s+/)
        if (!match || !address || extra || !valid(address))
          throw Error('分域策略每行填写域名模式和 DNS 地址，以空格分隔')
        if (policy.has(match)) throw Error('分域策略存在重复域名模式')
        policy.set(match, address)
      }
      if (dns.dnsMode && !['fake-ip', 'redir-host'].includes(dns.dnsMode)) throw Error('DNS 增强模式无效')
      config.dns = {
        enable: true,
        ipv6: !!dns.ipv6,
        nameserver: servers,
        ...(dns.dnsMode ? { 'enhanced-mode': dns.dnsMode } : {}),
        ...(policy.size ? { 'nameserver-policy': Object.fromEntries(policy) } : {}),
      }
    }
  }
  return config
}

export function expression(p: Processing, global = false) {
  if (!p.pattern) return
  try {
    return new RegExp(p.pattern, (p.ignoreCase ? 'i' : '') + (global ? 'g' : ''))
  } catch {
    throw Error('正则表达式无效，请检查括号和转义')
  }
}
