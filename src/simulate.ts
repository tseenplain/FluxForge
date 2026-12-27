import { groupItems, rowId } from './groupLayout.ts'
import { groupIssue, inheritGroups, makeGroup, type Group, type Strategy } from './groups.ts'
import { exportIssue, formats, Invalid, resolveDialers, serialize, type Profile } from './codec.ts'
import { continuation, type Graph, type Step } from './model.ts'
import { formatRuleIssue, ruleIssue, type Rule, type RuleProviders } from './rules.ts'
import { fromDefinition, memberRefs, nodeNames, pickMembers, type Definition } from './groups.ts'

const cities = [
  ['hk', '香港', 'Hong Kong', 'VLESS'],
  ['jp', '日本', 'Tokyo', 'Trojan'],
  ['sg', '新加坡', 'Singapore', 'Shadowsocks'],
  ['us', '美国', 'Los Angeles', 'VMess'],
  ['de', '德国', 'Frankfurt', 'VLESS'],
  ['fr', '法国', 'Paris', 'Trojan'],
]
const records = Array.from({ length: 24 }, (_, i) => {
  const [flag, region, city, protocol] = cities[i % cities.length]
  const seq = Math.floor(i / cities.length) + 1
  return {
    flag,
    region,
    name: region + ' · ' + city + ' 0' + seq,
    server: flag + '0' + Math.ceil(seq / 2) + '.example.com',
    protocol,
    port: seq % 2 ? 443 : 8443,
  }
})
export type Row = (typeof records)[number]
export type Result = {
  rules: Rule[]
  sourceIds: string[]
  before: Row[]
  after: Row[]
  groups: Group[]
  editableGroups?: Group[]
  issue: string
  ms: number
  sample: boolean
}
export type Source = {
  providers?: RuleProviders
  mode: string
  raw: string
  rows?: Row[]
  error?: string
  busy?: boolean
  sourceGroups?: number
  requiredGroups?: Group[]
}
export type Sources = Map<string, Source>
const privateData = new WeakMap<Row, Profile>()
// 保留规则集的原始来源配置，但不让其中的下载地址出现在预览或持久化草稿里。
const ruleSources = new WeakMap<Result, RuleProviders>()
const definitions = new WeakMap<Row, Map<string, Definition>>()
export function registerGroups(rows: Row[], groups: Definition[]) {
  const defs = new Map(groups.map((g) => [g.name, g]))
  for (const row of rows) definitions.set(row, defs)
}
const labels = {
  ss: 'Shadowsocks',
  trojan: 'Trojan',
  anytls: 'AnyTLS',
  tuic: 'TUIC',
  direct: '直连',
  vmess: 'VMess',
  vless: 'VLESS',
  http: 'HTTP',
  socks5: 'SOCKS5',
}
export function project(p: Profile): Row {
  const city = cities.find(
    ([flag, region, city]) =>
      p.name.includes(region) ||
      p.name.toLowerCase().includes(city.toLowerCase()) ||
      new RegExp('\\b' + flag + '\\b', 'i').test(p.name),
  )
  const row = {
    flag: city?.[0] ?? '',
    region: city?.[1] ?? '未知',
    name: p.name,
    server: p.server,
    protocol: labels[p.type],
    port: p.port,
  }
  privateData.set(row, p)
  return row
}
export function countUnverified(rows: Row[]) {
  return rows.filter((row) => privateData.get(row)?.skipCertVerify).length
}
function identity(row: Row) {
  const p = privateData.get(row)
  if (!p) return JSON.stringify([row.protocol, row.server, row.port])
  const headers = Object.entries(p.headers ?? {})
    .map(([key, value]) => [key.toLowerCase(), value])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return JSON.stringify([
    p.type,
    p.server,
    p.port,
    p.username,
    p.credential,
    p.cipher,
    p.tls,
    p.skipCertVerify,
    p.sni,
    p.path,
    p.host,
    headers,
    p.multiplex,
    p.udp,
    p.flow,
    p.fingerprint,
    p.reality,
    p.packetEncoding,
    p.tuic,
    p.dialer,
  ])
}
export function exportFile(result: Result, format: string) {
  if (result.issue || result.sample || !result.after.length) throw Error('无可导出的真实记录')
  return serialize(
    result.after.map((row) => privateData.get(row)!),
    format,
    result.groups,
    result.rules,
    ruleSources.get(result),
  )
}
type Item = { key: string; input?: Source; parents: Result[]; result: Result }
export type Cache = Map<string, Item>
export type Results = Map<string, Result>

// Cache one entry per graph node. Position, selection and viewport never affect data.
export function simulate(
  { nodes, edges }: Graph,
  sources: Sources = new Map(),
  cache: Cache = new Map(),
  target?: string,
  paused = false,
): Results {
  const memo: Results = new Map()
  const index = new Map(nodes.map((n) => [n.id, n]))
  for (const id of cache.keys()) if (!index.has(id)) cache.delete(id)
  function evaluate(n: Step): Result {
    const done = memo.get(n.id)
    if (done) return done
    const incoming = edges.filter((e) => e.target === n.id)
    // The upper list's groups precede any other data inputs in the lower list.
    if (n.data.kind === 'group') incoming.sort((a, b) => Number(continuation(b)) - Number(continuation(a)))
    const parents = incoming.map((e) => evaluate(index.get(e.source)!))
    const start = performance.now()
    const { kind, option } = n.data
    const input = sources.get(n.id)
    const sample = kind === 'input' ? option.startsWith('示例') : parents.some((p) => p.sample)
    const key = JSON.stringify([
      kind,
      option,
      kind === 'group' && n.data.name,
      n.data.group,
      n.data.moreGroups,
      n.data.listOrderEdited,
      n.data.emptyGroupList,
      n.data.rules,
    ])
    const prev = cache.get(n.id)
    if (
      prev &&
      prev.key === key &&
      input === prev.input &&
      prev.parents.length === parents.length &&
      parents.every((p, i) => p === prev.parents[i]) &&
      n.id !== target
    ) {
      memo.set(n.id, prev.result)
      return prev.result
    }
    if ((paused || target) && n.id !== target) {
      const pending = {
        before: [],
        after: [],
        sourceIds: [],
        groups: [],
        rules: [],
        issue: '等待重算',
        sample,
        ms: 0,
      }
      memo.set(n.id, pending)
      cache.delete(n.id)
      return pending
    }
    const tooMany = parents.reduce((a, b) => a + b.after.length, 0) > 1000
    const before = tooMany ? [] : parents.flatMap((p) => p.after)
    const upstreamIds = tooMany ? [] : parents.flatMap((p) => p.sourceIds)
    let after = before
    let order = before.map((_, i) => i)
    const positions: number[] = []
    let issue = parents.some((p) => p.issue) ? '上游未就绪' : !parents.length ? '等待连接' : ''
    if (kind === 'input') {
      if (sample) {
        issue = ''
        after = option.endsWith('B') ? records.slice(6, 18) : [...records, ...records.slice(0, 4)]
      } else {
        issue =
          !input || input.mode !== option
            ? '请导入数据'
            : input.busy
              ? '正在读取'
              : input.error || (!input.rows ? '等待导入' : '')
        after = input?.rows ?? []
      }
    } else if (tooMany) {
      issue = '超过 1000 条处理上限'
    } else if (sample && parents.some((p) => !p.sample)) {
      issue = '请勿混合示例与真实来源'
    } else if (kind === 'dedupe') {
      const seen = new Map<string, number>()
      order = order.filter((i) => {
        const r = before[i]
        const key = option === '节点名称' ? r.name : option === '服务器地址' ? r.server : identity(r)
        if (seen.has(key)) {
          positions[i] = seen.get(key)!
          return false
        }
        seen.set(key, seen.size)
        return true
      })
    } else if (kind === 'filter' && option !== '全部协议') {
      order = order.filter((i) => before[i].protocol === option)
    } else if (kind === 'merge' && option === '交替合并') {
      order = []
      for (let i = 0; order.length < before.length; i++) {
        let offset = 0
        for (const p of parents) {
          if (i < p.after.length) order.push(offset + i)
          offset += p.after.length
        }
      }
    } else if (kind === 'sort') {
      const field = option === '按协议' ? 'protocol' : 'name'
      order.sort(
        (a, b) =>
          before[a][field].localeCompare(before[b][field], 'zh-CN') * (option === '名称降序' ? -1 : 1),
      )
    }
    let groups: Group[] =
      kind === 'input' && !issue && input?.requiredGroups
        ? input.requiredGroups.map((g) => ({ ...g, id: JSON.stringify([n.id, 'source', g.name]) }))
        : []
    if (!issue && kind !== 'input') {
      after = order.map((i, j) => {
        positions[i] = j
        return before[i]
      })
      groups = inheritGroups(parents, positions)
      if (kind === 'group') {
        const keys = nodeNames(after, [])
        const refs = memberRefs(after, upstreamIds)
        // 导入组只按原配置内的名称解析，避免其他输入的同名节点覆盖引用。
        const sourcesByConfig = new Map<Map<string, Definition>, Map<string, number>>()
        after.forEach((row, i) => {
          const defs = definitions.get(row)
          if (!defs?.size) return
          const indexes = sourcesByConfig.get(defs) ?? new Map<string, number>()
          indexes.set(row.name, i)
          sourcesByConfig.set(defs, indexes)
        })
        for (const [i, item] of groupItems(n.data).entries()) {
          const settings = item.group
          let group = makeGroup(rowId(n.id, i), item.name, item.option as Strategy, settings, after, groups)
          if (settings.scope === '来源成员') {
            const config = [...sourcesByConfig.keys()].find((defs) => defs.has(settings.origin!))
            if (!config) {
              issue = '缺少原配置中的代理组，请重新导入来源或更换成员来源'
              break
            }
            group = fromDefinition(group, config.get(settings.origin!)!, sourcesByConfig.get(config)!, groups)
          }
          if (settings.picks) group = pickMembers(group, keys, refs, settings.picks)
          if (settings.scope === '节点输入' && settings.inputIds) {
            const selected = new Set(settings.inputIds)
            group.members = group.members.filter((index) => selected.has(upstreamIds[index]))
          }
          if (n.data.listOrderEdited) group.orderEdited = true
          groups.push(group)
        }
      }
      issue ||= groupIssue(groups, after.length, kind === 'output' && option === formats[1])
    }
    // 同一上游分叉再合流时，按对象身份保留其规则一次。
    const rules = [...new Set(parents.flatMap((p) => p.rules))]
    const providers: RuleProviders = Object.create(null)
    for (const table of [input?.providers, ...parents.map((p) => ruleSources.get(p))]) {
      if (!table) continue
      for (const [name, provider] of Object.entries(table)) {
        // 只在导出真正引用冲突定义时提示，普通节点合并不受影响。
        if (providers[name] === null) continue
        if (
          providers[name] &&
          providers[name] !== provider &&
          JSON.stringify(providers[name]) !== JSON.stringify(provider)
        )
          providers[name] = null
        else providers[name] = provider
      }
    }
    if (kind === 'rule' && option === '启用') rules.push(...(n.data.rules ?? []).filter((r) => !r.disabled))
    if (!issue && rules.length && (kind === 'rule' || kind === 'output')) {
      issue = ruleIssue(rules, [...groups.map((g) => g.name), ...nodeNames(after, groups, true)])
    }
    if (!issue && kind === 'output') issue = formatRuleIssue(rules, option === formats[1], providers)
    if (!issue && kind === 'output' && !formats.includes(option)) issue = '暂不支持该输出格式'
    if (!issue && kind === 'output' && !after.length) issue = '结果为空，已停止导出'
    if (!issue && kind === 'output' && !sample) {
      for (const row of after) {
        issue = exportIssue(privateData.get(row)!, option)
        if (issue) break
      }
      if (!issue && after.some((row) => privateData.get(row)?.dialer)) {
        try {
          resolveDialers(
            after.map((row) => privateData.get(row)!),
            groups,
          )
        } catch (e) {
          if (!(e instanceof Invalid)) throw e
          issue = e.message
        }
      }
    }
    if (issue) after = []
    const res = {
      rules,
      before,
      after,
      sourceIds: kind === 'input' ? after.map(() => n.id) : order.map((i) => upstreamIds[i]),
      groups: issue ? [] : groups,
      issue,
      sample,
      ms: performance.now() - start,
      ...(issue && kind === 'group' ? { editableGroups: groups } : {}),
    }
    if (Object.keys(providers).length) ruleSources.set(res, providers)
    cache.set(n.id, { input, key, parents, result: res })
    memo.set(n.id, res)
    return res
  }
  nodes.forEach(evaluate)
  return memo
}
