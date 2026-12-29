import { groupItems, groupPatch, listOffset, validItem, itemData, type GroupItem } from './groupLayout.ts'
import { validProcessing, type Processing } from './options.ts'
import type { Edge, Node, Viewport, XYPosition } from '@xyflow/react'
import { validLayout, type PreviewLayout } from './groups.ts'
import { defaults, protocols, strategies, validSettings, type Settings } from './groups.ts'
import { validRules, type Rule } from './rules.ts'

export const catalog = {
  input: {
    name: '节点输入',
    color: '#3784fa',
    field: '数据源',
    options: ['示例订阅', '示例订阅 B', '订阅链接', '节点文本'],
  },
  dedupe: {
    name: '节点去重',
    color: '#8854ef',
    field: '去重依据',
    options: ['完整连接配置', '服务器地址', '节点名称'],
  },
  filter: {
    name: '节点筛选',
    color: '#9a56e9',
    field: '保留协议',
    options: ['全部协议', ...protocols],
  },
  merge: { name: '节点合并', color: '#7059eb', field: '合并方式', options: ['顺序合并', '交替合并'] },
  sort: {
    name: '节点排序',
    color: '#7066ed',
    field: '排序方式',
    options: ['名称升序', '名称降序', '按协议'],
  },
  rename: { name: '节点重命名', color: '#8660cb', field: '批量重命名', options: ['启用', '停用'] },
  chain: { name: '链式代理', color: '#168290', field: '中转操作', options: ['设置中转', '清除中转', '停用'] },
  dns: { name: 'DNS 配置', color: '#336fce', field: 'DNS 解析', options: ['启用', '沿用原配置', '停用'] },
  basic: { name: '基础配置', color: '#586780', field: '客户端设置', options: ['启用', '停用'] },
  condition: { name: '条件分支', color: '#99732b', field: '保留条件', options: ['匹配', '不匹配', '停用'] },
  subflow: {
    name: '子工作流',
    color: '#6a57c3',
    field: '版本策略',
    options: ['固定版本', '跟随最新', '停用'],
  },
  group: { name: '代理组', color: '#087f96', field: '组策略', options: [...strategies] as string[] },
  rule: { name: '规则', color: '#bf6925', field: '分流规则', options: ['启用', '停用'] },
  output: {
    name: '格式输出',
    color: '#0cb585',
    field: '目标格式',
    options: ['Clash / Mihomo', 'Sing-box', 'Surge', 'Base64'],
  },
}
export type Kind = keyof typeof catalog
export type FlowRef = { id: string; version: number; draft: Draft }
export type Data = {
  flow?: FlowRef
  extensions?: Record<string, unknown>
  dnsLinked?: boolean
  processing?: Processing
  preview?: PreviewLayout[]
  kind: Kind
  name: string
  option: string
  collapsed: boolean
  group?: Settings
  rules?: Rule[]
  moreGroups?: GroupItem[]
  listName?: string
  listOrderEdited?: boolean
  emptyGroupList?: boolean
}
export type Step = Node<Data, 'step'>
export type Graph = { nodes: Step[]; edges: Edge[] }
export type Draft = Graph & { title: string; viewport?: Viewport }
export const storageKey = 'fluxforge.editor.v1'
export const width = 254
export const gap = 102

export function step(kind: Kind, id: string, position: XYPosition): Step {
  const spec = catalog[kind]
  return {
    id,
    type: 'step',
    position,
    data: {
      kind,
      name: spec.name,
      option: spec.options[0],
      collapsed: false,
      ...(kind === 'group' ? { group: { ...defaults } } : {}),
      ...(kind === 'rule' ? { rules: [] } : {}),
    },
  }
}
export const groupNext = 'group-next'
export const groupPrevious = 'group-previous'
export const continuation = (e: Pick<Edge, 'sourceHandle' | 'targetHandle'>) =>
  e.sourceHandle === groupNext && e.targetHandle === groupPrevious

export function link(
  source: string,
  target: string,
  sourceHandle?: string | null,
  targetHandle?: string | null,
): Edge {
  return {
    id: source + '->' + target,
    source,
    target,
    type: 'wire',
    ...(sourceHandle === groupNext && targetHandle === groupPrevious ? { sourceHandle, targetHandle } : {}),
  }
}
export const continueList = (source: string, target: string) => link(source, target, groupNext, groupPrevious)

export function groupOffset({ nodes, edges }: Graph, target: string) {
  let offset = 0
  const visited = new Set([target])
  let id = target
  for (;;) {
    const parent = edges.find((e) => e.target === id && continuation(e))
    if (!parent || visited.has(parent.source)) return offset
    visited.add(parent.source)
    const node = nodes.find((n) => n.id === parent.source)
    if (!node) return offset
    offset += groupItems(node.data).length
    id = node.id
  }
}
export function nextListName(nodes: Step[]) {
  const used = new Set(
    nodes.filter((n) => n.data.kind === 'group').map((n) => n.data.listName ?? '代理组列表'),
  )
  let i = 1
  const label = () => '代理组列表' + (i === 1 ? '' : i)
  while (used.has(label())) i++
  return label()
}
export function initial(): Draft {
  return {
    title: '我的工作流',
    nodes: (['input', 'dedupe', 'output'] as Kind[]).map((kind, i) =>
      step(kind, kind, { x: i * (width + gap), y: 0 }),
    ),
    edges: [link('input', 'dedupe'), link('dedupe', 'output')],
  }
}
export type ProjectTemplate = 'simple' | 'advanced' | 'empty'

export function exampleProject(template: ProjectTemplate): Draft {
  if (template === 'simple') return initial()
  if (template === 'empty') return { title: '空白工程', nodes: [], edges: [] }
  const at = (column: number, y = 0) => ({ x: column * 330, y })
  const a = step('input', 'input', at(0, -118))
  const b = step('input', 'input-b', at(0, 118))
  a.data.name = '节点输入 A'
  b.data.name = '节点输入 B'
  b.data.option = '示例订阅 B'
  const group = step('group', 'group', at(2, -listOffset(2)))
  group.data.listName = '代理组列表'
  Object.assign(
    group.data,
    groupPatch([
      {
        name: '亚洲优选',
        option: '自动测速',
        group: { ...defaults, scope: '名称匹配', keywords: '香港,日本,新加坡' },
      },
      { name: '节点选择', option: '手动选择', group: { ...defaults, scope: '上游组和节点' } },
    ]),
  )
  const rule = step('rule', 'rule', at(3))
  rule.data.rules = [
    { type: 'DOMAIN-SUFFIX', value: 'example.com', target: '亚洲优选' },
    { type: 'IP-CIDR', value: '192.168.0.0/16', target: 'DIRECT' },
    { type: 'MATCH', value: '', target: '节点选择' },
  ]
  const dns = step('dns', 'dns', at(4))
  dns.data.processing = { servers: '1.1.1.1\n8.8.8.8', ipv6: false }
  const mihomo = step('output', 'output', at(5, -118))
  const sing = step('output', 'sing-box', at(5, 118))
  mihomo.data.name = 'Mihomo 输出'
  sing.data.name = 'Sing-box 输出'
  sing.data.option = 'Sing-box'
  return {
    title: '高级配置',
    nodes: [a, b, step('dedupe', 'dedupe', at(1)), group, rule, dns, mihomo, sing],
    edges: [
      link(a.id, 'dedupe'),
      link(b.id, 'dedupe'),
      link('dedupe', group.id),
      link(group.id, rule.id),
      link(rule.id, dns.id),
      link(dns.id, mihomo.id),
      link(dns.id, sing.id),
    ],
  }
}

// 仅记录已建立关联，避免用户删除卡片后，下次打开又把它补回。DNS 内容仍留在数据源中。
export function attachImportedDns(draft: Draft, inputId: string): Draft {
  const input = draft.nodes.find((n) => n.id === inputId && n.data.kind === 'input')
  if (!input || input.data.dnsLinked) return draft
  let id = 'dns'
  for (let i = 2; draft.nodes.some((n) => n.id === id); i++) id = 'dns-' + i
  const dx = width + gap
  const dns = step('dns', id, { x: input.position.x + dx, y: input.position.y })
  dns.data.option = '沿用原配置'
  const nodes = draft.nodes.flatMap((n) => {
    if (n === input) return [{ ...input, data: { ...input.data, dnsLinked: true } }, dns]
    if (n.position.x > input.position.x) return [{ ...n, position: { ...n.position, x: n.position.x + dx } }]
    return [n]
  })
  const edges = draft.edges.map((e) => (e.source === inputId ? link(id, e.target) : e))
  return { title: draft.title, nodes, edges: [link(inputId, id), ...edges] }
}

export function clean(graph: Graph): Graph {
  return {
    nodes: graph.nodes.map(
      ({
        id,
        position,
        data: {
          kind,
          name,
          option,
          collapsed,
          group,
          moreGroups,
          listName,
          listOrderEdited,
          emptyGroupList,
          rules,
          preview,
          processing,
          dnsLinked,
          flow,
          extensions,
        },
      }) => ({
        id,
        type: 'step',
        position: { x: position.x, y: position.y },
        data: {
          kind,
          name,
          option,
          collapsed: !!collapsed,
          ...(kind === 'subflow' && flow ? { flow } : {}),
          ...(kind === 'output' && extensions ? { extensions } : {}),
          ...(kind === 'input' && dnsLinked ? { dnsLinked: true } : {}),
          ...(processing ? { processing: { ...processing } } : {}),
          ...(preview?.length ? { preview } : {}),
          ...(kind === 'rule'
            ? {
                rules: (rules ?? []).map(({ type, value, target, disabled, noResolve, remote }) => ({
                  type,
                  ...(remote && type === 'RULE-SET' ? { remote } : {}),
                  value,
                  target,
                  ...(disabled && { disabled }),
                  ...(noResolve && { noResolve }),
                })),
              }
            : {}),
          ...(kind === 'group'
            ? {
                group: itemData({ name, option, group: group! }).group,
                ...(listName ? { listName } : {}),
                ...(listOrderEdited ? { listOrderEdited: true } : {}),
                ...(emptyGroupList ? { emptyGroupList: true } : {}),
                ...(moreGroups?.length ? { moreGroups: moreGroups.map(itemData) } : {}),
              }
            : {}),
        },
      }),
    ),
    edges: graph.edges.map((e) => link(e.source, e.target, e.sourceHandle, e.targetHandle)),
  }
}

// 通过去重、合并等单元接入的来源也算已连接，避免再接一条绕过处理的边。
export function upstreamInputs({ nodes, edges }: Graph, target: string) {
  const parents = new Map<string, string[]>()
  for (const edge of edges) {
    const list = parents.get(edge.target) ?? []
    list.push(edge.source)
    parents.set(edge.target, list)
  }
  const visited = new Set([target])
  for (const id of visited) {
    for (const parent of parents.get(id) ?? []) visited.add(parent)
  }
  return nodes.filter((n) => n.data.kind === 'input' && visited.has(n.id)).map((n) => n.id)
}

export function connectionError(
  { nodes, edges }: Graph,
  source: string,
  target: string,
  sourceHandle?: string | null,
  targetHandle?: string | null,
) {
  const a = nodes.find((n) => n.id === source)
  const b = nodes.find((n) => n.id === target)
  if (!a || !b || a.data.kind === 'output' || b.data.kind === 'input') return '请选择有效的输入和输出端口'
  if (sourceHandle || targetHandle) {
    if (
      sourceHandle !== groupNext ||
      targetHandle !== groupPrevious ||
      a.data.kind !== 'group' ||
      b.data.kind !== 'group'
    )
      return '承接端口仅用于连接两个代理组列表的下端与上端'
    if (edges.some((e) => continuation(e) && (e.source === source || e.target === target)))
      return '代理组列表的承接端口只能连接一路'
  }
  if (edges.some((e) => e.source === source && e.target === target)) return '这两个节点已连接'
  const visited = new Set([target])
  for (const id of visited) {
    if (id === source) return '无法连接，工作流中不能出现循环'
    for (const edge of edges) if (edge.source === id) visited.add(edge.target)
  }
  if (!['merge', 'dedupe', 'group'].includes(b.data.kind) && edges.some((e) => e.target === target))
    return '该输入已有连线，请先断开或使用合并节点'
  return ''
}

export function restore(raw: string, path: string[] = []): Draft {
  const draft: Draft = JSON.parse(raw)
  const ids = new Set<string>()
  if (!Array.isArray(draft.nodes) || !Array.isArray(draft.edges) || typeof draft.title !== 'string')
    throw Error()
  for (const node of draft.nodes) {
    const { kind, option, name } = node.data
    if (node.data.flow) {
      const ref = node.data.flow
      if (
        kind !== 'subflow' ||
        typeof ref.id !== 'string' ||
        !ref.id ||
        !Number.isInteger(ref.version) ||
        ref.version < 1
      )
        throw Error('子工作流引用无效')
      if (path.includes(ref.id)) throw Error('子工作流循环引用 · ' + [...path, ref.id].join(' → '))
      if (path.length >= 10) throw Error('子工作流最多嵌套 10 层')
      ref.draft = restore(JSON.stringify(ref.draft), [...path, ref.id])
    }
    if (
      node.data.extensions !== undefined &&
      (kind !== 'output' ||
        !node.data.extensions ||
        typeof node.data.extensions !== 'object' ||
        Array.isArray(node.data.extensions))
    )
      throw Error('输出模板须为对象')
    if (
      !Object.hasOwn(catalog, kind) ||
      (node.data.processing !== undefined && !validProcessing(node.data.processing)) ||
      (node.data.preview !== undefined && !validLayout(node.data.preview)) ||
      !catalog[kind].options.includes(option) ||
      (kind === 'rule' && !validRules(node.data.rules)) ||
      (kind === 'group' && !validSettings(node.data.group!)) ||
      (node.data.emptyGroupList !== undefined &&
        (kind !== 'group' ||
          typeof node.data.emptyGroupList !== 'boolean' ||
          (node.data.emptyGroupList && !!node.data.moreGroups?.length))) ||
      (node.data.listOrderEdited !== undefined &&
        (kind !== 'group' || typeof node.data.listOrderEdited !== 'boolean')) ||
      (node.data.listName !== undefined &&
        (kind !== 'group' ||
          typeof node.data.listName !== 'string' ||
          !node.data.listName.trim() ||
          node.data.listName.length > 128)) ||
      (node.data.moreGroups !== undefined &&
        (kind !== 'group' ||
          !Array.isArray(node.data.moreGroups) ||
          !node.data.moreGroups.every(validItem))) ||
      typeof name !== 'string' ||
      typeof node.id !== 'string' ||
      !node.id ||
      ids.has(node.id) ||
      !Number.isFinite(node.position.x) ||
      !Number.isFinite(node.position.y)
    )
      throw Error()
    if (kind === 'input' && /^订阅输入(?: [0-9]+)?$/.test(name))
      node.data.name = name.replace('订阅输入', catalog.input.name)
    ids.add(node.id)
  }
  const checked: Graph = { nodes: draft.nodes, edges: [] }
  for (const e of draft.edges) {
    const problem = connectionError(checked, e.source, e.target, e.sourceHandle, e.targetHandle)
    if (problem) throw Error(problem + ' · ' + e.source + ' → ' + e.target)
    checked.edges.push(e)
  }
  const v = draft.viewport
  if (v && (![v.x, v.y, v.zoom].every(Number.isFinite) || v.zoom <= 0)) throw Error()
  const graph = clean(checked),
    merged = combineGroups(graph)
  return {
    ...merged,
    title: draft.title,
    viewport: graph !== merged ? undefined : v && { x: v.x, y: v.y, zoom: v.zoom },
  }
}

// Old drafts can contain one node per group. Only combine a direct, unbranched run.
export function combineGroups(graph: Graph): Graph {
  const { nodes, edges } = graph
  const byId = new Map(nodes.map((n) => [n.id, n]))
  // 只有唯一上游时才折叠旧的串联组，保留汇入多路输入的边界。
  const incoming = new Map<string, string | undefined>()
  const outgoing = new Map<string, string[]>()
  for (const e of edges) {
    incoming.set(e.target, incoming.has(e.target) ? undefined : e.source)
    const next = outgoing.get(e.source) ?? []
    next.push(e.target)
    outgoing.set(e.source, next)
  }
  const parent = (n: Step) => byId.get(incoming.get(n.id) ?? '')
  const canJoin = (n?: Step) =>
    n?.data.kind === 'group' &&
    !n.data.listName &&
    !n.data.emptyGroupList &&
    outgoing.get(n.id)?.length === 1 &&
    !edges.some((e) => e.source === n.id && continuation(e))
  const replacements = new Map<string, Step>(),
    owners = new Map<string, string>()
  for (const first of nodes) {
    if (
      first.data.kind !== 'group' ||
      first.data.listName ||
      first.data.emptyGroupList ||
      canJoin(parent(first)) ||
      edges.some((e) => e.target === first.id && continuation(e))
    )
      continue
    let last = first
    const items = groupItems(first.data)
    while (canJoin(last)) {
      const child = byId.get(outgoing.get(last.id)![0])
      if (
        child?.data.kind !== 'group' ||
        child.data.listName ||
        child.data.emptyGroupList ||
        parent(child) !== last
      )
        break
      items.push(...groupItems(child.data))
      owners.set(child.id, first.id)
      last = child
    }
    const before = parent(first)
    const after = byId.get(outgoing.get(last.id)?.[0] ?? '')
    const vertical = before && first.position.x === before.position.x && first.position.y > before.position.y
    if (first === last && !vertical) continue
    const simple =
      before &&
      outgoing.get(before.id)?.length === 1 &&
      outgoing.get(last.id)?.length === 1 &&
      after?.data.kind === 'output'
    const position = simple
      ? { x: before.position.x + width + gap, y: before.position.y - listOffset(items.length) }
      : first.position
    replacements.set(first.id, { ...first, position, data: { ...first.data, ...groupPatch(items) } })
    if (simple)
      replacements.set(after.id, {
        ...after,
        position: { x: position.x + width + gap, y: before.position.y },
      })
  }
  if (!replacements.size) return graph
  return {
    nodes: nodes.filter((n) => !owners.has(n.id)).map((n) => replacements.get(n.id) ?? n),
    edges: edges
      .filter((e) => !owners.has(e.target))
      .map((e) => link(owners.get(e.source) ?? e.source, e.target, e.sourceHandle, e.targetHandle)),
  }
}
