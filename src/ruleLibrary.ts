import { parseDocument } from 'yaml'
import { parseRuleLine, ruleIssue, type Rule } from './rules.ts'

export const collections = [
  ['基础网络', '局域网', '192.168.0.0/16', '10.0.0.0/8', '172.16.0.0/12', '127.0.0.0/8'],
  ['基础网络', '本地域名', 'localhost', 'local', 'lan'],
  ['开发服务', 'GitHub', 'github.com', 'githubusercontent.com', 'githubassets.com'],
  ['开发服务', '软件仓库', 'npmjs.org', 'pypi.org', 'docker.com', 'docker.io'],
  ['开发服务', 'AI 服务', 'openai.com', 'chatgpt.com', 'anthropic.com', 'claude.ai'],
  ['影音', '视频服务', 'youtube.com', 'googlevideo.com', 'netflix.com', 'nflxvideo.net'],
  ['影音', '音乐服务', 'spotify.com', 'scdn.co', 'music.apple.com'],
  ['办公', '微软服务', 'microsoft.com', 'office.com', 'live.com'],
  ['办公', '协作工具', 'slack.com', 'notion.so', 'zoom.us'],
].map(([category, name, ...values]) => ({ category, name, values }))

// 目录只记录公开地址，远程内容仅在用户主动读取时由现有导入服务请求。
export const online = [
  ['reject', '广告拦截'],
  ['private', '私有域名'],
  ['direct', '直连域名'],
  ['proxy', '代理域名'],
  ['apple', 'Apple'],
  ['icloud', 'iCloud'],
  ['google', 'Google'],
  ['gfw', 'GFW'],
  ['lancidr', '局域网 IP'],
  ['cncidr', '国内 IP'],
  ['telegramcidr', 'Telegram IP'],
  ['applications', '应用程序'],
].map(([id, name]) => ({
  id,
  name,
  url: 'https://cdn.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/' + id + '.txt',
  behavior: (id.endsWith('cidr') ? 'ipcidr' : id === 'applications' ? 'classical' : 'domain') as NonNullable<
    Rule['remote']
  >['behavior'],
}))

export function plainRule(value: string, target: string): Rule {
  if (value.includes(',')) {
    const r = parseRuleLine(value + ',DirectTarget')
    return { ...r, target }
  }
  const type = value.includes('/') ? (value.includes(':') ? 'IP-CIDR6' : 'IP-CIDR') : 'DOMAIN-SUFFIX'
  return { type, value: value.replace(/^\+?\./, ''), target }
}
export function readCollection(
  text: string,
  target: string,
  behavior: NonNullable<Rule['remote']>['behavior'],
) {
  let entries: unknown[]
  if (/^\s*(?:payload:|\{|\[)/m.test(text)) {
    const doc = parseDocument(text, { logLevel: 'silent' })
    if (doc.errors.length) throw Error('规则集 YAML / JSON 无效')
    const value = doc.toJS({ maxAliasCount: 100 })
    entries = Array.isArray(value) ? value : value?.payload
    if (!Array.isArray(entries)) throw Error('规则集缺少 payload 列表')
  } else
    entries = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
  const rules: Rule[] = []
  let skipped = 0
  const seen = new Set<string>()
  for (const item of entries) {
    try {
      if (typeof item !== 'string') throw Error()
      const line = item.trim()
      let r: Rule
      if (behavior === 'classical') {
        if (!line.includes(',')) throw Error()
        const suffix = line.endsWith(',no-resolve')
        r = parseRuleLine((suffix ? line.slice(0, -11) : line) + ',' + target + (suffix ? ',no-resolve' : ''))
      } else if (behavior === 'domain') {
        if (/[,/:*]/.test(line)) throw Error()
        r = line.startsWith('+.') ? plainRule(line, target) : { type: 'DOMAIN', value: line, target }
      } else {
        if (!line.includes('/') || line.includes(',')) throw Error()
        r = plainRule(line, target)
      }
      const id = r.type + ',' + r.value
      if (seen.has(id) || ruleIssue([r]) || ['MATCH', 'RULE-SET'].includes(r.type)) throw Error()
      seen.add(id)
      rules.push(r)
    } catch {
      skipped++
    }
  }
  if (!rules.length) throw Error('未识别到可用条目，请核对规则类型')
  return { rules, skipped }
}

export function addRules(current: Rule[], incoming: Rule[], targets: string[]) {
  const rows = current.slice()
  const set = new Set(
    rows.filter((r) => !r.disabled).map((r) => JSON.stringify([r.type, r.value.toLowerCase()])),
  )
  const fresh = incoming.filter((r) => {
    const k = JSON.stringify([r.type, r.value.toLowerCase()])
    if (set.has(k)) return false
    set.add(k)
    return true
  })
  if (!fresh.length) throw Error('这些规则已存在')
  const last = rows.findIndex((r) => r.type === 'MATCH' && !r.disabled)
  rows.splice(last < 0 ? rows.length : last, 0, ...fresh)
  const error = ruleIssue(rows, targets)
  if (error) throw Error(error)
  return rows
}
