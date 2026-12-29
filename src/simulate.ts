import { dnsOutput, type ImportedDns } from './importedDns.ts'
import { groupItems, rowId } from './groupLayout.ts'
import { expandFlows } from './subflows.ts'
import { extensionFields } from './options.ts'
import { expression, globalOptions, type Globals } from './options.ts'
import { arrangeMembers, previewKeys, ranked, sortNames } from './groups.ts'
import { groupIssue, inheritGroups, makeGroup, type Group, type Strategy } from './groups.ts'
import {
  clipboardItems,
  editProfile,
  exportIssue,
  formats,
  Invalid,
  limit,
  parseSource,
  resolveDialers,
  serialize,
  type Profile,
  type RowEdit,
} from './codec.ts'
import { continuation, upstreamInputs, type Graph, type Step } from './model.ts'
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
export type Row = (typeof records)[number] & { dialer?: string }
export type Result = {
  extensions?: Record<string, unknown>
  dnsNotes?: string[]
  globals?: Globals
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
  importedDns?: ImportedDns
  refreshInfo?: string
  providers?: RuleProviders
  mode: string
  raw: string
  rows?: Row[]
  error?: string
  busy?: boolean
  sourceGroups?: number
  requiredGroups?: Group[]
  removedNames?: Set<string>
}
export type Sources = Map<string, Source>
const privateData = new WeakMap<Row, Profile>()
// 保留规则集的原始来源配置，但不让其中的下载地址出现在预览或持久化草稿里。
const ruleSources = new WeakMap<Result, RuleProviders>()
const dnsSources = new WeakMap<Result, ImportedDns[]>()
const definitions = new WeakMap<Row, Map<string, Definition>>()
const originalNames = new WeakMap<Row, string>()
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
    ...(p.dialer ? { dialer: p.dialer } : {}),
    port: p.port,
  }
  privateData.set(row, p)
  return row
}
export function canEditRow(row: Row) {
  return privateData.has(row)
}
export function copyRows(rows: Row[]) {
  if (!rows.length || !rows.every(canEditRow)) throw new Invalid('请选择真实节点')
  const proxies = clipboardItems(rows.map((row) => privateData.get(row)!))
  const text = JSON.stringify({ proxies })
  if (new TextEncoder().encode(text).length > limit) throw new Invalid('节点配置超过 1 MiB，请减少节点数量')
  return text
}

// 原始行按下标保留，增补行独立保存，避免把整个订阅和规则集再写入一次。
export type RowChanges = { kept: number[]; added?: string; edits: [number, RowEdit][]; sortNames?: string[] }
function retainRows(source: Source, indices: number[]): Source {
  const before = source.rows!
  const positions: number[] = []
  const rows = indices.map((i, pos) => {
    if (!Number.isInteger(i) || !before[i] || positions[i] !== undefined) throw new Invalid('节点序号无效')
    positions[i] = pos
    return before[i]
  })
  const removedNames = new Set(source.removedNames)
  before.forEach((row, i) => {
    if (positions[i] === undefined && definitions.get(row)?.size)
      removedNames.add(originalNames.get(row) ?? row.name)
  })
  const requiredGroups =
    source.requiredGroups && inheritGroups([{ after: before, groups: source.requiredGroups }], positions)
  return { ...source, rows, removedNames, requiredGroups }
}

export function changeRows(
  source: Source,
  changes: Partial<RowChanges>,
  remove: Set<Row>,
  append: Row[] = [],
) {
  const before = source.rows!
  const kept = changes.kept ?? before.map((_, i) => i)
  const indices = before.flatMap((r, i) => (remove.has(r) ? [] : [i]))
  if (indices.length + append.length > 1000) throw new Invalid('单个输入最多支持 1000 条记录')
  const next = retainRows(source, indices)
  const originals = indices.filter((i) => i < kept.length)
  const edits = new Map(changes.edits)
  const added = next.rows!.slice(originals.length).concat(append)
  next.rows!.push(...append)
  const metadata: RowChanges = {
    sortNames: next.rows!.map((row) => sortNames.get(row) ?? row.name),
    kept: originals.map((i) => kept[i]),
    added: added.length ? copyRows(added) : undefined,
    edits: originals.flatMap<[number, RowEdit]>((i, j) => (edits.has(i) ? [[j, edits.get(i)!]] : [])),
  }
  return { next, metadata }
}

export function restoreRows(source: Source, changes: Partial<RowChanges>) {
  const next = changes.kept ? retainRows(source, changes.kept) : source
  if (changes.added) next.rows!.push(...parseSource(changes.added).map(project))
  next.rows!.forEach((row, i) => {
    const key = changes.sortNames?.[i]
    if (key) sortNames.set(row, key)
  })
  for (const [index, patch] of changes.edits ?? []) {
    if (Number.isInteger(index) && next.rows![index]) next.rows![index] = modifyRow(next.rows![index], patch)
  }
  return next
}
export function hasDialerReference(rows: Row[], name: string) {
  return rows.some((row) => privateData.get(row)?.dialer === name)
}
export function checkDialers(result: Result) {
  resolveDialers(
    result.after.map((row) => privateData.get(row)!),
    result.groups,
  )
}
export function modifyRow(row: Row, edit: RowEdit): Row {
  const profile = privateData.get(row)
  if (!profile) throw new Invalid('示例数据不可编辑，请先导入真实节点')
  const changed = project(editProfile(profile, edit))
  sortNames.set(changed, sortNames.get(row) ?? row.name)
  const defs = definitions.get(row)
  if (defs) definitions.set(changed, defs)
  originalNames.set(changed, originalNames.get(row) ?? row.name)
  return changed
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
  if (result.issue || result.sample || !result.after.length) throw Error(result.issue || '无可导出的真实记录')
  return serialize(
    result.after.map((row) => privateData.get(row)!),
    format,
    result.groups,
    result.rules,
    ruleSources.get(result),
    result.globals,
    dnsSources.get(result)?.[0],
    result.extensions,
  )
}

// 仅在用户打开 DNS 预览时读取配置。当前单元显示原值，输出分支按实际格式转换。
export function previewDns(result: Result, format?: string) {
  const original = dnsSources.get(result)?.[0]
  const custom = result.globals?.dns
  const sing = format ? format === formats[1] : !custom && !!original?.sing
  const notes = format ? (result.dnsNotes ?? []) : [...(original?.omitted ?? [])]
  const source = custom ? '自定义' : original ? '原配置' : ''
  let issue = result.issue
  if (!format && custom && issue === '等待连接') {
    issue = ''
    notes.push('当前单元尚未连接，仅预览本单元设置')
  }
  const config = (): Record<string, unknown> | undefined => {
    if (issue) return
    if (custom) return globalOptions({ dns: custom }, sing).dns as Record<string, unknown>
    if (!original) return
    if (!format) return original.config
    const names = nodeNames(result.after, result.groups, !!result.rules.length)
    return dnsOutput(
      original,
      sing,
      [...names, ...result.groups.map((g) => g.name)],
      ruleSources.get(result) ?? {},
    ).config
  }
  try {
    return { config: config(), sing, source, issue, notes }
  } catch (error) {
    return { config: undefined, sing, source, issue: (error as Error).message, notes }
  }
}
// 处理单元只生成当前分支的派生行，编辑和删除仍指向原始输入。
const originals = new WeakMap<Row, Row>()
export const inputRow = (row: Row) => originals.get(row) ?? row

function processRows(data: Step['data'], rows: Row[], ids: string[], groups: Group[], rules: Rule[]) {
  const p = data.processing ?? {}
  const keys = previewKeys(rows, ids)
  const selected = p.selected && new Set(p.selected)
  const pattern = expression(p)
  const replacement = expression(p, true)
  const target =
    data.option === '清除中转' ? '' : p.targetKey ? rows[keys.indexOf(p.targetKey)]?.name : (p.target ?? '')
  if (data.kind === 'chain' && target === undefined) throw Error('找不到前置节点，请重新选择')
  const skip = new Set<number>()
  if (data.kind === 'chain' && target) {
    // 前置组本身依赖的节点保持原样，避免批量设置后产生自引用。
    const targets = new Set([target])
    for (const name of targets) {
      const g = groups.find((g) => (g.origin ?? g.name) === name || g.name === name)
      if (g) {
        g.members.forEach((i) => skip.add(i))
        g.children.forEach((child) => targets.add(child))
      } else if (name !== 'DIRECT' && name !== 'REJECT') {
        const i = rows.findIndex((r) => r.name === name)
        if (i < 0) throw Error('找不到中转目标，请重新选择')
        skip.add(i)
      }
    }
  }
  let index = 0
  const variables = new Map<string, string>()
  for (const line of (p.variables ?? '').split('\n')) {
    if (!line.trim()) continue
    const pos = line.indexOf('=')
    const key = line.slice(0, pos).trim()
    if (pos < 1 || !/^[\w.-]+$/.test(key)) throw Error('变量请按 名称=值 每行一项填写')
    variables.set(key, line.slice(pos + 1).trim())
  }
  const names = rows.map((r, i) => {
    if (data.kind !== 'rename' || (selected && !selected.has(keys[i])) || (pattern && !pattern.test(r.name)))
      return r.name
    const name = replacement ? r.name.replace(replacement, p.replace ?? '') : r.name
    const number = String(++index).padStart(2, '0')
    function interpolate(text: string) {
      const fields = new Map([
        ...variables,
        ['name', r.name],
        ['region', r.region],
        ['protocol', r.protocol],
        ['index', number],
      ] as [string, string][])
      return text.replace(/\{\{([\w.-]+)\}\}|\{n\}/g, (_, key) => {
        if (!key) return number
        if (!fields.has(key)) throw Error('未定义变量 · ' + key)
        return fields.get(key)!
      })
    }
    const value = (
      interpolate(p.prefix ?? '') +
      (replacement ? interpolate(name) : name) +
      interpolate(p.suffix ?? '')
    ).trim()
    if (!value || value.length > 128 || /[\x00-\x1f]/.test(value))
      throw Error('重命名后名称须为 1–128 个有效字符')
    return value
  })
  const changed = new Map<string, string>()
  const oldNames = nodeNames(rows, groups, !!rules.length)
  const newNames = nodeNames(
    names.map((name) => ({ name })),
    groups,
    !!rules.length,
  )
  oldNames.forEach((name, i) => {
    if (name !== newNames[i]) changed.set(name, newNames[i])
  })
  const after = rows.map((row, i) => {
    let dialer = row.dialer
    if (dialer && dialer !== 'DIRECT' && !groups.some((g) => (g.origin ?? g.name) === dialer)) {
      const j = rows.findIndex((r) => r.name === dialer)
      if (j >= 0) dialer = names[j]
    }
    if (
      data.kind === 'chain' &&
      (target || data.option === '清除中转') &&
      !skip.has(i) &&
      row.protocol !== '直连' &&
      (!selected || selected.has(keys[i])) &&
      (!pattern || pattern.test(row.name))
    )
      dialer = target || undefined
    if (names[i] === row.name && dialer === row.dialer) return row
    const next = canEditRow(row)
      ? modifyRow(row, {
          name: names[i],
          server: row.server,
          port: row.port,
          dialer: dialer ?? '',
        })
      : { ...row, name: names[i], dialer }
    originals.set(next, inputRow(row))
    sortNames.set(next, sortNames.get(row) ?? row.name)
    return next
  })
  return {
    after,
    rules: rules.map((rule) =>
      changed.has(rule.target) ? { ...rule, target: changed.get(rule.target)! } : rule,
    ),
  }
}
type Item = { key: string; input?: Source; parents: Result[]; result: Result }
export type Cache = Map<string, Item>
export type Results = Map<string, Result>

// Cache one entry per graph node. Position, selection and viewport never affect data.
export function simulate(
  graph: Graph,
  sources: Sources = new Map(),
  cache: Cache = new Map(),
  target?: string,
  paused = false,
): Results {
  const { nodes, edges, errors } = expandFlows(graph)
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
      n.data.preview,
      n.data.processing,
      n.data.dnsLinked,
      n.data.flow,
      n.data.extensions,
      errors.get(n.id),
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
    if (kind === 'subflow') issue = errors.get(n.id) || parents.find((p) => p.issue)?.issue || issue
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
    } else if (kind === 'condition' && option !== '停用') {
      try {
        const settings = n.data.processing ?? {}
        const pattern = expression(settings)
        const field = settings.field ?? 'name'
        if (field === 'count' && !/^\d+$/.test(settings.pattern ?? '')) throw Error('请填写节点数量阈值')
        order = order.filter((i) => {
          const row = before[i]
          const hit =
            field === 'count'
              ? before.length >= Number(settings.pattern)
              : !pattern ||
                pattern.test(
                  field === 'protocol'
                    ? row.protocol
                    : field === 'region'
                      ? row.region
                      : field === 'server'
                        ? row.server
                        : row.name,
                )
          return option === '匹配' ? hit : !hit
        })
      } catch (e) {
        issue = (e as Error).message
      }
    } else if (kind === 'filter') {
      try {
        const pattern = expression(n.data.processing ?? {})
        order = order.filter(
          (i) =>
            (option === '全部协议' || before[i].protocol === option) &&
            (!pattern || pattern.test(before[i].name)),
        )
      } catch (error) {
        issue = (error as Error).message
      }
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
        const sourcesByConfig = new Map<
          Map<string, Definition>,
          { indexes: Map<string, number>; removed?: Set<string> }
        >()
        after.forEach((row, i) => {
          const defs = definitions.get(row)
          if (!defs?.size) return
          const config = sourcesByConfig.get(defs) ?? {
            indexes: new Map<string, number>(),
            removed: sources.get(upstreamIds[i])?.removedNames,
          }
          config.indexes.set(originalNames.get(row) ?? row.name, i)
          sourcesByConfig.set(defs, config)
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
            const def = config.get(settings.origin!)!
            const { indexes, removed } = sourcesByConfig.get(config)!
            const refs = removed?.size ? def.refs.filter((ref) => !removed.has(ref)) : def.refs
            group = fromDefinition(group, { ...def, refs }, indexes, groups)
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
    }
    let sourceIds = kind === 'input' ? after.map(() => n.id) : order.map((i) => upstreamIds[i])
    if (!issue && n.data.preview?.length) {
      const layout = new Map(n.data.preview.map((item) => [item.group, item]))
      const keys = previewKeys(after, sourceIds)
      groups = groups.map((g) => (layout.has(g.name) ? arrangeMembers(g, layout.get(g.name)!, keys) : g))
      const rowOrder = layout.get('')?.order
      if (rowOrder) {
        const sequence = ranked(
          after.map((_, i) => i),
          rowOrder,
          (i) => keys[i],
        )
        const positions: number[] = []
        sequence.forEach((i, pos) => {
          positions[i] = pos
        })
        groups = inheritGroups([{ after, groups }], positions)
        after = sequence.map((i) => after[i])
        sourceIds = sequence.map((i) => sourceIds[i])
      }
    }
    if (!issue) issue = groupIssue(groups, after.length, kind === 'output' && option === formats[1])
    // 同一上游分叉再合流时，按对象身份保留其规则一次。
    let rules = [...new Set(parents.flatMap((p) => p.rules))]
    const globals: Globals = {}
    for (const field of ['basic', 'dns'] as const) {
      if (kind === field && option === '启用') globals[field] = n.data.processing ?? {}
      else
        for (const parent of parents) {
          const config = parent.globals?.[field]
          if (!config) continue
          if (globals[field] && JSON.stringify(globals[field]) !== JSON.stringify(config))
            issue ||= '上游' + (field === 'dns' ? ' DNS ' : '基础') + '配置冲突，请在合并后统一配置'
          globals[field] = config
        }
    }
    if (!issue)
      try {
        if (kind === 'basic' || kind === 'dns' || kind === 'output')
          globalOptions(globals, kind === 'output' && option === formats[1])
        if ((kind === 'rename' || kind === 'chain') && option !== '停用') {
          const processed = processRows(n.data, after, sourceIds, groups, rules)
          after = processed.after
          rules = processed.rules
          if (!sample && kind === 'chain')
            resolveDialers(
              after.map((r) => privateData.get(r)!),
              groups,
            )
        }
      } catch (error) {
        issue = (error as Error).message
      }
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
    for (const r of rules) {
      if (!r.remote || r.type !== 'RULE-SET') continue
      const definition = { type: 'http', ...r.remote }
      if (
        Object.hasOwn(providers, r.value) &&
        JSON.stringify(providers[r.value]) !== JSON.stringify(definition)
      )
        providers[r.value] = null
      else providers[r.value] = definition
    }
    if (!issue && kind === 'output')
      try {
        extensionFields(n.data.extensions, option)
      } catch (e) {
        issue = (e as Error).message
      }
    // 旧发布快照没有画布卡片，继续沿用当时的 DNS。新工程只在原配置单元所在分支激活。
    let dns =
      input?.importedDns && !n.data.dnsLinked
        ? [input.importedDns]
        : [...new Set(parents.flatMap((p) => dnsSources.get(p) ?? []))]
    if (kind === 'dns' && option === '沿用原配置') {
      dns = upstreamInputs({ nodes, edges }, n.id).flatMap((id) => sources.get(id)?.importedDns ?? [])
      if (!dns.length) issue ||= '上游没有保留的 DNS 设置，请切换为自定义或停用'
      delete globals.dns
    }
    let dnsNotes: string[] | undefined
    if (kind === 'output' && dns.length) {
      if (globals.dns) dnsNotes = ['已启用 DNS 配置单元，原配置的 DNS 已被覆盖']
      else if (
        dns.some(
          (item) =>
            item.sing !== dns[0].sing || JSON.stringify(item.config) !== JSON.stringify(dns[0].config),
        )
      )
        issue ||= '多路来源的 DNS 配置冲突，请添加 DNS 配置单元统一设置'
      else {
        const report = dnsOutput(
          dns[0],
          option === formats[1],
          [...groups.map((g) => g.name), ...nodeNames(after, groups, !!rules.length)],
          providers,
        )
        issue ||= report.issue
        dnsNotes = report.notes
      }
    }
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
      extensions: n.data.extensions,
      dnsNotes,
      globals,
      rules,
      before,
      after,
      sourceIds,
      groups: issue ? [] : groups,
      issue,
      sample,
      ms: performance.now() - start,
      ...(issue && kind === 'group' ? { editableGroups: groups } : {}),
    }
    if (Object.keys(providers).length) ruleSources.set(res, providers)
    if (dns.length) dnsSources.set(res, dns)
    cache.set(n.id, { input, key, parents, result: res })
    memo.set(n.id, res)
    return res
  }
  nodes.forEach(evaluate)
  return memo
}
