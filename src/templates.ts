import { parseDocument, stringify } from 'yaml'
import { clean, exampleProject, restore, step, link, type Draft, type Graph, type FlowRef } from './model.ts'
import { asFlow, checkReferences } from './subflows.ts'

export type Revision = { raw: string; base?: { id: string; version: number } }
export type Template = { id: string; name: string; builtIn?: boolean; versions: Revision[] }
const key = 'fluxforge.templates.v1'
const simple = exampleProject('simple')
const advanced = exampleProject('advanced')
// 通用模板不能假设订阅名称中一定有地区关键词。
for (const n of advanced.nodes)
  if (n.data.kind === 'group') {
    n.data.name = '自动优选'
    n.data.group = { ...n.data.group!, scope: '全部节点', keywords: '' }
  }
for (const n of advanced.nodes)
  for (const r of n.data.rules ?? []) if (r.target === '亚洲优选') r.target = '自动优选'
const standard = structuredClone(advanced)
standard.nodes = standard.nodes.filter((n) => !['input-b', 'sing-box'].includes(n.id))
standard.edges = standard.edges.filter((e) => e.source !== 'input-b' && e.target !== 'sing-box')
const process = step('rename', 'label', { x: 712, y: 0 })
process.data.processing = { prefix: '{{region}} · ', suffix: ' #{{index}}' }
const labels = {
  ...simple,
  nodes: [...simple.nodes.slice(0, 2), process, step('output', 'output', { x: 1068, y: 0 })],
  edges: [link('input', 'dedupe'), link('dedupe', 'label'), link('label', 'output')],
}
export const builtinTemplates = [simple, standard, advanced, labels].map((draft, i) => {
  const name = ['精简去重', '标准分流', '高级双输出', '地区编号'][i]
  return {
    id: 'builtin-' + i,
    name,
    builtIn: true,
    versions: [{ raw: JSON.stringify({ ...draft, title: name }) }],
  } as Template
})

export function library(): Template[] {
  try {
    const raw = localStorage.getItem(key)
    const local: Template[] = raw ? JSON.parse(raw) : []
    return [...builtinTemplates, ...local]
  } catch {
    return [...builtinTemplates]
  }
}
export function writeLibrary(items: Template[]) {
  localStorage.setItem(key, JSON.stringify(items.filter((t) => !t.builtIn)))
}
export function parseDocumentText(text: string) {
  if (new TextEncoder().encode(text).length > 1024 * 1024) throw Error('模板不能超过 1 MiB')
  const doc = parseDocument(text, { logLevel: 'silent', strict: true })
  if (doc.errors.length) throw Error('无法解析 YAML / JSON · ' + doc.errors[0].message.split('\n')[0])
  const value = doc.toJS({ maxAliasCount: 100 })
  if (!value || Array.isArray(value) || typeof value !== 'object') throw Error('请提供配置对象')
  return value
}
export function templateDraft(raw: string, id?: string) {
  const data = parseDocumentText(raw)
  if (
    !Array.isArray(data.nodes) ||
    !data.nodes.length ||
    data.nodes.length > 200 ||
    !Array.isArray(data.edges) ||
    data.edges.length > 500
  )
    throw Error('需要包含 nodes 和 edges 的 FluxForge 工作流模板，限 1–200 个单元和 500 条连线')
  const draft = restore(JSON.stringify(data), id ? [id] : [])
  checkReferences(draft, id ? [id] : [])
  return draft
}
export function sourceCode(raw: string, yaml = false) {
  const obj = parseDocumentText(raw)
  return yaml ? stringify(obj, { lineWidth: 0 }) : JSON.stringify(obj, null, 2)
}
export function saveVersion(
  all: Template[],
  name: string,
  raw: string,
  id?: string,
  base?: Revision['base'],
) {
  const title = name.trim()
  if (!title || title.length > 36) throw Error('请填写 1–36 字的模板名')
  const old = all.find((t) => t.id === id)
  if (old?.builtIn) throw Error('内置模板请另存为个人模板')
  const nextId = id ?? crypto.randomUUID()
  const draft = templateDraft(raw, nextId)
  const revision = { raw, base }
  const trail = [nextId]
  let parent = base
  while (parent) {
    if (trail.includes(parent.id))
      throw Error(
        '模板继承循环 · ' +
          [...trail, parent.id].map((id) => all.find((t) => t.id === id)?.name ?? title).join(' → '),
      )
    trail.push(parent.id)
    const inherited: Revision | undefined = all.find((t) => t.id === parent?.id)?.versions[parent.version - 1]
    if (!inherited) throw Error('基础模板版本缺失，请另存为独立模板')
    parent = inherited.base
  }
  const item: Template = { id: nextId, name: title, versions: [...(old?.versions ?? []), revision] }
  const items = [...all.filter((t) => t.id !== nextId), item]
  resolveLive(draft, items, [nextId])
  for (const owner of items) {
    if (owner.id === nextId || owner.builtIn) continue
    const head = templateDraft(owner.versions.at(-1)!.raw, owner.id)
    resolveLive(head, items, [owner.id])
  }
  writeLibrary(items)
  return item
}
export function flowRef(item: Template, version = item.versions.length): FlowRef {
  const rev = item.versions[version - 1]
  if (!rev) throw Error('未找到版本 · ' + item.name + ' v' + version)
  const draft = templateDraft(rev.raw, item.id)
  asFlow(draft)
  return { id: item.id, version, draft: { ...draft, title: item.name } }
}

export function resolveLive<T extends Graph>(graph: T, items: Template[], path: string[] = []): T {
  let changed = false
  const nodes = graph.nodes.map((n) => {
    const ref = n.data.flow
    if (n.data.kind !== 'subflow' || n.data.option !== '跟随最新' || !ref) return n
    const item = items.find((t) => t.id === ref.id)
    if (!item) throw Error('实时引用缺失 · ' + [...path, ref.id].join(' → '))
    if (path.includes(item.id))
      throw Error(
        '子工作流循环引用 · ' +
          [...path, item.id].map((id) => items.find((t) => t.id === id)?.name ?? id).join(' → '),
      )
    const next = flowRef(item)
    next.draft = resolveLive(next.draft, items, [...path, item.id])
    if (JSON.stringify(next) === JSON.stringify(ref)) return n
    changed = true
    return { ...n, data: { ...n.data, flow: next } }
  })
  return changed ? { ...graph, nodes } : graph
}

type Dict = Record<string, unknown>
const object = (v: unknown): v is Dict => !!v && typeof v === 'object' && !Array.isArray(v)
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
// 从基线到本地的差异覆盖到目标版本。带 ID 的集合按标识合并，其他数组作为整体替换。
export function overlay(base: unknown, local: unknown, next: unknown): unknown {
  if (equal(base, local)) return next
  if (
    Array.isArray(base) &&
    Array.isArray(local) &&
    Array.isArray(next) &&
    [...base, ...local, ...next].every((v) => object(v) && typeof v.id === 'string')
  ) {
    const old = new Map(base.map((n) => [n.id, n])),
      overrides = new Map(local.map((n) => [n.id, n]))
    const updated = new Map(next.map((n) => [n.id, n]))
    return [
      ...local.flatMap((n) =>
        old.has(n.id) && !updated.has(n.id) && equal(old.get(n.id), n)
          ? []
          : [overlay(old.get(n.id), n, updated.get(n.id))],
      ),
      ...next.filter((n) => !old.has(n.id) && !overrides.has(n.id)),
    ]
  }
  if (
    Array.isArray(base) &&
    Array.isArray(local) &&
    Array.isArray(next) &&
    base.length === local.length &&
    local.length === next.length
  )
    return local.map((item, i) => overlay(base[i], item, next[i]))
  if (!object(base) || !object(local) || !object(next)) return local
  const result = { ...next }
  for (const k of new Set([...Object.keys(base), ...Object.keys(local)])) {
    if (!Object.hasOwn(local, k)) delete result[k]
    else if (!equal(base[k], local[k]))
      Object.defineProperty(result, k, {
        value: overlay(base[k], local[k], next[k]),
        enumerable: true,
        configurable: true,
        writable: true,
      })
  }
  return result
}
export function fromCanvas(graph: Graph, title: string, previous?: string) {
  const next = { ...clean(graph), title }
  if (!previous) return JSON.stringify(next, null, 2)
  return JSON.stringify(overlay(templateDraft(previous), next, parseDocumentText(previous)), null, 2)
}
export function differences(a: Draft, b: Draft) {
  const byId = new Map(a.nodes.map((n) => [n.id, n]))
  const lines: string[] = []
  for (const node of b.nodes) {
    const old = byId.get(node.id)
    if (!old) lines.push('新增 · ' + node.data.name)
    else if (!equal(node.data, old.data)) lines.push('修改 · ' + node.data.name)
    byId.delete(node.id)
  }
  for (const n of byId.values()) lines.push('移除 · ' + n.data.name)
  if (!equal(a.edges, b.edges)) lines.push('连线有变化')
  return lines
}
