export const strategies = ['手动选择', '自动测速', '故障转移', '负载均衡'] as const
export type Strategy = (typeof strategies)[number]
export const scopes = ['全部节点', '节点输入', '名称匹配', '指定协议', '仅上游组', '上游组和节点'] as const
export const protocols = [
  'VLESS',
  'Trojan',
  'Shadowsocks',
  'VMess',
  'HTTP',
  'SOCKS5',
  'AnyTLS',
  'TUIC',
  '直连',
]
export type MemberRef = [sourceId: string, name: string]
// 空组名表示节点表顺序，组内策略按名称标识，普通节点按来源区分。
export type PreviewLayout = { group: string; order?: string[]; removed?: string[]; added?: string[] }
export function validLayout(value: PreviewLayout[]) {
  return Array.isArray(value) && value.every((item) => item && typeof item.group === 'string' &&
    [item.order, item.removed, item.added].every((list) =>
      list === undefined || (Array.isArray(list) && list.every((key) => typeof key === 'string'))))
}
// 排序使用首次建立的标识。节点显示名与订阅名称都可能在后续变更。
export const sortNames = new WeakMap<{ name: string }, string>()
export function previewKeys(rows: { name: string }[], ids: string[]) {
  return memberRefs(rows.map((row) => ({ name: sortNames.get(row) ?? row.name })), ids).map((ref) => JSON.stringify(ref))
}
export function ranked<T>(values: T[], order: string[] | undefined, key: (item: T) => string) {
  if (!order?.length) return values
  const rank = new Map(order.map((name, i) => [name, i]))
  return [...values].sort((a, b) => (rank.get(key(a)) ?? order.length) - (rank.get(key(b)) ?? order.length))
}
export function arrangeMembers(g: Group, layout: PreviewLayout, keys: string[]): Group {
  const items = new Set(g.sequence ?? [...g.children, ...g.members])
  for (const name of layout.added ?? []) items.add(name)
  for (const name of layout.removed ?? []) items.delete(name)
  const sequence = ranked([...items], layout.order, (item) => typeof item === 'number' ? keys[item] : '@' + item)
  return { ...g, sequence, members: sequence.filter((v): v is number => typeof v === 'number'),
    children: sequence.filter((v): v is string => typeof v === 'string') }
}
export type Settings = {
  scope: (typeof scopes)[number] | '来源成员'
  origin?: string
  inputIds?: string[]
  picks?: (string | MemberRef)[]
  keywords: string
  protocol: string
  interval: number
}
export const defaults: Settings = { scope: '全部节点', keywords: '', protocol: 'VLESS', interval: 300 }
export function validSettings(s: Settings) {
  return (
    s &&
    (s.scope === '来源成员' ? typeof s.origin === 'string' && !!s.origin : scopes.includes(s.scope)) &&
    protocols.includes(s.protocol) &&
    (s.inputIds === undefined ||
      (s.scope === '节点输入' &&
        Array.isArray(s.inputIds) &&
        s.inputIds.every((id) => typeof id === 'string' && !!id))) &&
    (s.picks === undefined ||
      (Array.isArray(s.picks) &&
        s.picks.length <= 1000 &&
        s.picks.every(
          (key) =>
            typeof key === 'string' ||
            (Array.isArray(key) && key.length === 2 && key.every((v) => typeof v === 'string')),
        ))) &&
    typeof s.keywords === 'string' &&
    s.keywords.length <= 200 &&
    Number.isInteger(s.interval) &&
    s.interval >= 1 &&
    s.interval <= 86400
  )
}
export type Group = {
  sourceOnly?: boolean
  orderEdited?: boolean
  origin?: string
  sequence?: (string | number)[]
  url?: string
  tolerance?: number
  sourceOrder?: number
  id: string
  name: string
  strategy: Strategy
  interval: number
  members: number[]
  children: string[]
}

export function makeGroup(
  id: string,
  name: string,
  strategy: Strategy,
  settings: Settings,
  rows: { name: string; protocol: string }[],
  upstream: Group[],
): Group {
  const { scope, interval, keywords, protocol } = settings
  const words = keywords
    .toLowerCase()
    .split(/[,，]/)
    .map((w) => w.trim())
    .filter(Boolean)
  const members: number[] = []
  rows.forEach((r, i) => {
    if (scope === '仅上游组') return
    if (scope === '指定协议' && r.protocol !== protocol) return
    if (scope === '名称匹配' && !words.some((w) => r.name.toLowerCase().includes(w))) return
    members.push(i)
  })
  const children = scope === '仅上游组' || scope === '上游组和节点' ? upstream.map((g) => g.name) : []
  return { id, name, strategy, interval, members, children, origin: settings.origin }
}

export type Definition = {
  name: string
  strategy: Strategy
  interval: number
  refs: string[]
  url?: string
  tolerance?: number
  sourceOrder?: number
}
export function fromDefinition(
  group: Group,
  def: Definition,
  indexes: Map<string, number>,
  upstream: Group[],
) {
  const nested = new Map(upstream.map((g) => [g.origin ?? g.name, g.name]))
  const sequence = def.refs.map((ref) => nested.get(ref) ?? indexes.get(ref) ?? ref)
  return {
    ...group,
    url: def.url,
    tolerance: def.tolerance,
    sourceOrder: def.sourceOrder,
    sequence,
    members: sequence.filter((x): x is number => typeof x === 'number'),
    children: sequence.filter((x): x is string => typeof x === 'string'),
  }
}

// 同名节点在各自来源内编号，其他输入的断开或重连不会改变手选成员的归属。
export function memberRefs(rows: { name: string }[], sourceIds: string[]): MemberRef[] {
  const positions = new Map<string, number[]>()
  sourceIds.forEach((id, i) => {
    const list = positions.get(id) ?? []
    list.push(i)
    positions.set(id, list)
  })
  const refs: MemberRef[] = []
  for (const [id, list] of positions) {
    const names = nodeNames(
      list.map((i) => rows[i]),
      [],
    )
    list.forEach((pos, i) => {
      refs[pos] = [id, names[i]]
    })
  }
  return refs
}

// 旧草稿按全局显示名选取。混合组保留子组、内置策略和已选节点的顺序。
export function pickMembers(
  group: Group,
  keys: string[],
  refs: MemberRef[],
  picks: (string | MemberRef)[],
): Group {
  const chosen = new Set(picks.map((pick) => JSON.stringify(pick)))
  const members = keys.flatMap((key, i) =>
    chosen.has(JSON.stringify(refs[i])) || chosen.has(JSON.stringify(key)) ? [i] : [],
  )
  if (!group.sequence) return { ...group, members }
  const remaining = new Set(members)
  const sequence = group.sequence.filter((ref) => typeof ref === 'string' || remaining.delete(ref))
  sequence.push(...remaining)
  return { ...group, members, sequence }
}

// Each branch uses local row positions. Rebase them after filtering, sorting, deduplication or merging.
export function inheritGroups(parents: { after: unknown[]; groups: Group[] }[], positions: number[]) {
  const groups = new Map<string, Group>()
  let offset = 0
  for (const parent of parents) {
    for (const g of parent.groups) {
      const prev = groups.get(g.id)
      const members = new Set(prev?.members)
      for (const i of g.members) {
        const pos = positions[offset + i]
        if (pos !== undefined) members.add(pos)
      }
      const sequence = g.sequence
        ? [
            ...new Set([
              ...(prev?.sequence ?? []),
              ...g.sequence.flatMap<string | number>((m) => {
                if (typeof m === 'string') return [m]
                const pos = positions[offset + m]
                return pos === undefined ? [] : [pos]
              }),
            ]),
          ]
        : undefined
      groups.set(g.id, { ...g, sequence, members: [...members].sort((a, b) => a - b) })
    }
    offset += parent.after.length
  }
  return [...groups.values()]
}

const reserved = ['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'GLOBAL']
export function groupIssue(groups: Group[], size: number, sing = false) {
  const names = new Set<string>()
  for (const g of groups) {
    // Mihomo 允许显式声明 GLOBAL 组，仍保留普通节点的名称避让。
    if (
      !g.name.trim() ||
      (g.name !== 'GLOBAL' && reserved.includes(g.name.toUpperCase())) ||
      /[\x00-\x1f]/.test(g.name)
    )
      return '请更换代理组名称，不能使用空名称或内置策略名'
    if (names.has(g.name)) return '代理组重名，请修改「' + g.name + '」'
    if (!g.members.length && !g.children.length)
      return '代理组「' + g.name + '」没有成员，请检查匹配条件或上游连接'
    if (
      g.children.some((c) => !names.has(c) && !['DIRECT', 'REJECT'].includes(c)) ||
      g.members.some((i) => !Number.isInteger(i) || i < 0 || i >= size)
    )
      return '代理组「' + g.name + '」存在无效引用'
    if (sing && (g.strategy === '故障转移' || g.strategy === '负载均衡'))
      return '「' + g.name + '」的' + g.strategy + '仅支持 Mihomo，请更换策略或输出格式'
    if (sing && g.children.includes('REJECT')) return '当前 Sing-box 输出不支持组内 REJECT，请使用 Mihomo'
    names.add(g.name)
  }
  return ''
}

export function nodeNames(rows: { name: string }[], groups: Group[], hasRules = false) {
  const used = new Set(groups.length || hasRules ? [...reserved, ...groups.map((g) => g.name)] : [])
  return rows.map((r) => {
    let name = r.name,
      i = 1
    while (used.has(name)) name = r.name + ' (' + ++i + ')'
    used.add(name)
    return name
  })
}
export function memberNames(group: Group, names: string[]) {
  if (group.sequence) return group.sequence.map((m) => (typeof m === 'number' ? names[m] : m))
  return [...group.children, ...group.members.map((i) => names[i])]
}
const types = { 手动选择: 'select', 自动测速: 'url-test', 故障转移: 'fallback', 负载均衡: 'load-balance' }
export const testUrl = 'https://www.gstatic.com/generate_204'
export function encodeGroups(groups: Group[], names: string[], sing: boolean) {
  return groups.map((g) => {
    const members = memberNames(g, names)
    const test = g.strategy !== '手动选择'
    const settings = test
      ? {
          url: g.url || testUrl,
          interval: sing ? g.interval + 's' : g.interval,
          ...(g.strategy === '自动测速' && g.tolerance !== undefined ? { tolerance: g.tolerance } : {}),
        }
      : {}
    return sing
      ? { type: test ? 'urltest' : 'selector', tag: g.name, outbounds: members, ...settings }
      : { name: g.name, type: types[g.strategy], proxies: members, ...settings }
  })
}
