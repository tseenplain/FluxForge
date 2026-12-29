import ipaddr from 'ipaddr.js'

export const ruleTypes = [
  'DOMAIN',
  'DOMAIN-SUFFIX',
  'DOMAIN-KEYWORD',
  'IP-CIDR',
  'IP-CIDR6',
  'GEOIP',
  'GEOSITE',
  'RULE-SET',
  'DST-PORT',
  'DOMAIN-REGEX',
  'NETWORK',
  'PROCESS-NAME',
  'AND',
  'OR',
  'NOT',
  'MATCH',
] as const
export type Rule = {
  remote?: { url: string; behavior: 'domain' | 'ipcidr' | 'classical'; interval: number }
  type: (typeof ruleTypes)[number]
  value: string
  target: string
  disabled?: boolean
  noResolve?: boolean
}
export const isNetwork = (type: string) => type === 'IP-CIDR' || type === 'IP-CIDR6'
export const canSkipResolve = (type: string) => isNetwork(type) || type === 'GEOIP' || type === 'RULE-SET'
const isLogical = (type: string) => ['AND', 'OR', 'NOT'].includes(type)
export const localMatch = (type: string) =>
  ['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'MATCH'].includes(type) || isNetwork(type)
export type RuleProviders = Record<string, Record<string, unknown> | null>

// 规则集定义可能包含带凭证的地址。仅在导出时从来源中取用，不写入画布。
export function referencedSets(rule: Rule) {
  if (rule.type === 'RULE-SET') return [rule.value]
  if (!isLogical(rule.type)) return []
  return [...rule.value.matchAll(/\(\s*RULE-SET\s*,\s*([^,()]+)/gi)].map((match) => match[1].trim())
}

export function validRules(value: unknown): value is Rule[] {
  return (
    Array.isArray(value) &&
    value.length <= 2000 &&
    value.every(
      (r) =>
        r &&
        ruleTypes.includes(r.type) &&
        (r.remote === undefined ||
          (r.type === 'RULE-SET' &&
            r.remote &&
            typeof r.remote.url === 'string' &&
            /^https?:\/\/[^\s]+$/.test(r.remote.url) &&
            ['domain', 'ipcidr', 'classical'].includes(r.remote.behavior) &&
            Number.isInteger(r.remote.interval) &&
            r.remote.interval >= 60 &&
            r.remote.interval <= 604800)) &&
        typeof r.value === 'string' &&
        r.value.length <= 4096 &&
        typeof r.target === 'string' &&
        r.target.length <= 4096 &&
        (r.disabled === undefined || typeof r.disabled === 'boolean') &&
        (r.noResolve === undefined || typeof r.noResolve === 'boolean'),
    )
  )
}

export function ruleLine(r: Rule) {
  const fields = r.type === 'MATCH' ? [r.type, r.target] : [r.type, r.value, r.target]
  if (r.noResolve) fields.push('no-resolve')
  return (r.disabled ? '# ' : '') + fields.join(',')
}

export function parseRuleLine(line: string): Rule {
  const disabled = line.startsWith('#')
  const parts = line.replace(/^#\s*/, '').split(',')
  const type = parts.shift()?.trim().toUpperCase() as Rule['type']
  const noResolve =
    canSkipResolve(type) && parts.length >= 3 && parts.at(-1)?.trim().toLowerCase() === 'no-resolve'
  if (noResolve) parts.pop()
  // 从行尾取策略，逻辑表达式和正则中的逗号属于条件本身。
  const target = parts.pop()?.trim() ?? ''
  const compound = isLogical(type) || type === 'DOMAIN-REGEX'
  if (!ruleTypes.includes(type) || (!compound && parts.length !== (type === 'MATCH' ? 0 : 1)))
    throw Error('类型或字段数量不正确')
  const value = parts.join(',').trim()
  return { type, value, target, ...(disabled && { disabled }), ...(noResolve && { noResolve: true }) }
}

export function ruleIssue(rules: Rule[], targets?: string[]) {
  if (!validRules(rules)) return '规则格式无效或超过 2000 条'
  const available = targets && new Set(['DIRECT', 'REJECT', ...targets])
  const seen = new Map<string, number>()
  let last = 0
  for (const [i, r] of rules.entries()) {
    const prefix = '第 ' + (i + 1) + ' 条规则'
    if (r.disabled) continue
    if (last) return prefix + ' 无法命中，请把第 ' + last + ' 条 MATCH 移到最后'
    if (!r.target.trim() || /[,\r\n]/.test(r.target) || (available && !available.has(r.target)))
      return prefix + ' 的目标无效，请重新选择节点或代理组'
    if (r.noResolve && !canSkipResolve(r.type)) return prefix + ' 不支持 no-resolve'
    if (r.type !== 'MATCH' && (!r.value.trim() || /[\r\n]/.test(r.value))) return prefix + ' 的匹配条件无效'
    if (r.type === 'MATCH') {
      if (r.value) return prefix + ' 的 MATCH 不需要匹配值'
      last = i + 1
    } else if (isNetwork(r.type)) {
      const valid =
        r.type === 'IP-CIDR'
          ? ipaddr.IPv4.isValidCIDRFourPartDecimal(r.value)
          : ipaddr.IPv6.isValidCIDR(r.value)
      if (!valid || r.value.includes('%')) return prefix + ' 的 IP 网段无效'
    } else if (isLogical(r.type)) {
      if (!r.value.startsWith('((') || !r.value.endsWith('))')) return prefix + ' 的逻辑条件格式无效'
    } else if (r.type === 'DST-PORT') {
      if (
        !r.value.split('/').every((s) => {
          const range = s.split('-')
          return (
            range.length <= 2 &&
            range.every((n) => /^\d{1,5}$/.test(n) && +n > 0 && +n <= 65535) &&
            +range[0] <= Number(range.at(-1))
          )
        })
      )
        return prefix + ' 的目标端口无效'
    } else if (r.type === 'NETWORK') {
      if (!/^(tcp|udp)$/i.test(r.value)) return prefix + ' 的网络协议无效'
    } else if (
      localMatch(r.type) &&
      (!r.value ||
        /[\s,/:*?#]/.test(r.value) ||
        (r.type !== 'DOMAIN-KEYWORD' &&
          (r.value.startsWith('.') || r.value.endsWith('.') || r.value.includes('..'))))
    ) {
      return prefix + ' 的域名或关键词无效'
    }
    const key = r.type + ',' + (localMatch(r.type) ? r.value.toLowerCase() : r.value)
    if (seen.has(key)) return prefix + ' 与第 ' + seen.get(key) + ' 条匹配条件重复'
    seen.set(key, i + 1)
  }
  return ''
}

// 仅比较本地输入，不发送网络请求或解析域名。
export function matchRule(rules: Rule[], input: string) {
  const host = input.trim().toLowerCase().replace(/\.$/, '')
  if (!host) return -1
  const ip =
    ipaddr.IPv4.isValidFourPartDecimal(host) || ipaddr.IPv6.isValid(host) ? ipaddr.parse(host) : undefined
  return rules.findIndex((r) => {
    if (r.disabled) return false
    if (!localMatch(r.type)) return false
    if (r.type === 'MATCH') return true
    if (isNetwork(r.type)) {
      if (!ip || !ipaddr.isValidCIDR(r.value)) return false
      const range = ipaddr.parseCIDR(r.value)
      return ip.kind() === range[0].kind() && ip.match(range)
    }
    if (ip) return false
    const value = r.value.toLowerCase()
    if (r.type === 'DOMAIN-KEYWORD') return host.includes(value)
    return host === value || (r.type === 'DOMAIN-SUFFIX' && host.endsWith('.' + value))
  })
}

const fields = {
  'DOMAIN-REGEX': 'domain_regex',
  DOMAIN: 'domain',
  'DOMAIN-SUFFIX': 'domain_suffix',
  'DOMAIN-KEYWORD': 'domain_keyword',
  'IP-CIDR': 'ip_cidr',
  'IP-CIDR6': 'ip_cidr',
}
export function formatRuleIssue(rules: Rule[], sing: boolean, providers: RuleProviders) {
  for (const r of rules) {
    if (sing && !localMatch(r.type) && r.type !== 'DOMAIN-REGEX')
      return r.type + ' 暂不支持转换为 Sing-box，请使用 Mihomo 或停用该条规则'
    for (const name of referencedSets(r)) {
      if (!Object.hasOwn(providers, name)) return '缺少规则集定义，请重新载入原始配置或修改引用'
      if (providers[name] === null) return '存在同名但定义不同的规则集，请区分来源'
    }
  }
  return ''
}
export function singRoute(rules: Rule[]) {
  const entries = []
  let final: string | undefined
  for (const r of rules) {
    if (r.type === 'MATCH' && r.target !== 'REJECT') {
      final = r.target
      continue
    }
    const action = r.target === 'REJECT' ? { action: 'reject' } : { action: 'route', outbound: r.target }
    if (r.type === 'MATCH') entries.push(action)
    else if (Object.hasOwn(fields, r.type))
      entries.push({ [fields[r.type as keyof typeof fields]]: [r.value], ...action })
    else throw Error('不支持此分流规则')
  }
  return { rules: entries, ...(final && { final }) }
}

// 单条 sing-box 复合条件不可拆开，避免把“且”误转为“或”。
function readSingRule(item: unknown): Rule[] {
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error()
  const rules: Rule[] = []
  const { action = 'route', outbound, ...condition } = item as Record<string, unknown>
  const target = action === 'reject' ? 'REJECT' : outbound
  if (
    (action !== 'route' && action !== 'reject') ||
    (action === 'reject' && outbound !== undefined) ||
    typeof target !== 'string'
  )
    throw Error()
  const keys = Object.keys(condition)
  if (!keys.length) return [{ type: 'MATCH', value: '', target }]
  const key = keys[0]
  const type = (Object.keys(fields) as (keyof typeof fields)[]).find((t) => fields[t] === key)
  if (!type || keys.length !== 1) throw Error()
  const values = Array.isArray(condition[key]) ? condition[key] : [condition[key]]
  if (!values.length) throw Error()
  for (const v of values) {
    if (typeof v !== 'string') throw Error()
    rules.push({ type: key === 'ip_cidr' && v.includes(':') ? 'IP-CIDR6' : type, value: v, target })
  }
  return rules
}

export type RuleReport = {
  skipped: number
  reasons: string[]
  providers: number
  extra: boolean
}

// 逐项归一化，错误行仅记录序号与原因，避免将完整配置或来源地址带入提示。
export function importRules(value: unknown, sing: boolean, targets: string[], providers: RuleProviders = {}) {
  const rules: Rule[] = []
  const report: RuleReport = { skipped: 0, reasons: [], providers: 0, extra: false }
  const sets = new Set<string>()
  const known = new Set(['DIRECT', 'REJECT', ...targets])
  const seen = new Set<string>()
  let ended = false
  const skip = (index: number, reason: string) => {
    report.skipped++
    if (report.reasons.length < 5) report.reasons.push('第 ' + (index + 1) + ' 条 · ' + reason)
  }
  const append = (rule: Rule, index: number) => {
    const error = ruleIssue([rule])
    if (error) return skip(index, error.replace(/^第 1 条规则\s*/, ''))
    if (rules.length >= 2000) return skip(index, '超出 2000 条上限')
    if (!rule.disabled) {
      if (ended) return skip(index, '位于兜底规则之后')
      if (!known.has(rule.target)) return skip(index, '目标节点或代理组不存在')
      const dependencies = referencedSets(rule)
      if (dependencies.some((name) => !Object.hasOwn(providers, name))) return skip(index, '缺少规则集定义')
      const key = rule.type + ',' + (localMatch(rule.type) ? rule.value.toLowerCase() : rule.value)
      if (seen.has(key)) return skip(index, '条件重复，保留先出现的规则')
      seen.add(key)
      dependencies.forEach((name) => sets.add(name))
      ended = rule.type === 'MATCH'
    }
    rules.push(rule)
  }
  const route =
    sing && value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined
  if (route) report.extra = Object.keys(route).some((k) => k !== 'rules' && k !== 'final')
  const entries = sing ? (route ? (route.rules ?? []) : undefined) : value
  if (!Array.isArray(entries)) skip(0, '规则表格式无效')
  else {
    entries.forEach((entry, index) => {
      try {
        const parsed = sing ? readSingRule(entry) : [parseRuleLine(entry.trim())]
        parsed.forEach((r) => append(r, index))
      } catch {
        const type = typeof entry === 'string' ? entry.split(',', 1)[0].trim() : ''
        skip(index, (/^[A-Z][A-Z0-9-]{0,24}$/.test(type) ? type + ' · ' : '') + '不支持的条件或格式')
      }
    })
    if (route?.final !== undefined) {
      if (typeof route.final === 'string')
        append({ type: 'MATCH', value: '', target: route.final }, entries.length)
      else skip(entries.length, '默认策略格式无效')
    }
  }
  report.providers = sets.size
  return { rules, report }
}
