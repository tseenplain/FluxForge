import { clean, link, step, upstreamInputs, type Draft, type Graph, type Step } from './model.ts'
import { groupItems } from './groupLayout.ts'

export function asFlow(draft: Draft) {
  const inputs = draft.nodes.filter((n) => n.data.kind === 'input')
  const outputs = draft.nodes.filter((n) => n.data.kind === 'output')
  if (inputs.length !== 1 || outputs.length !== 1) throw Error('子工作流需要一个输入和一个输出')
  const input = inputs[0],
    output = outputs[0]
  const end = draft.edges.find((e) => e.target === output.id)
  if (!end || end.source === input.id) throw Error('子工作流需要至少一个处理单元')
  const reach = new Set([output.id])
  for (const id of reach) for (const edge of draft.edges) if (edge.target === id) reach.add(edge.source)
  if (
    reach.size !== draft.nodes.length ||
    draft.nodes.some((n) => n !== input && !draft.edges.some((e) => e.target === n.id))
  )
    throw Error('子工作流中存在未连接的单元')
  return { input, output, end }
}

// 选区只接受单入口和单出口，不能悄悄丢弃其他分支。
export function selectionDraft(graph: Graph, title: string): Draft {
  const chosen = graph.nodes.filter((n) => n.selected && !['input', 'output'].includes(n.data.kind))
  const ids = new Set(chosen.map((n) => n.id))
  const edges = graph.edges.filter((e) => ids.has(e.source) && ids.has(e.target))
  const heads = chosen.filter((n) => !edges.some((e) => e.target === n.id))
  const tails = chosen.filter((n) => !edges.some((e) => e.source === n.id))
  if (
    heads.length !== 1 ||
    tails.length !== 1 ||
    graph.edges.some(
      (e) =>
        (ids.has(e.target) && !ids.has(e.source) && e.target !== heads[0].id) ||
        (ids.has(e.source) && !ids.has(e.target) && e.source !== tails[0].id),
    )
  )
    throw Error('请选中一段连续、单入口单出口的处理单元')
  const a = step('input', crypto.randomUUID(), { x: heads[0].position.x - 356, y: heads[0].position.y })
  const b = step('output', crypto.randomUUID(), { x: tails[0].position.x + 356, y: tails[0].position.y })
  return {
    title,
    ...clean({
      nodes: [a, ...chosen, b],
      edges: [link(a.id, heads[0].id), ...edges, link(tails[0].id, b.id)],
    }),
  }
}

export function checkReferences(draft: Draft, path: string[] = []) {
  for (const { data } of draft.nodes) {
    if (!data.flow) continue
    const { id, draft: child } = data.flow
    const chain = [...path, id]
    if (path.includes(id)) throw Error('子工作流循环引用 · ' + chain.join(' → '))
    asFlow(child)
    checkReferences(child, chain)
  }
}

export function expandOne(graph: Graph, n: Step, detach = false): Graph {
  const ref = n.data.flow
  if (!ref) throw Error('请选择已发布的子工作流')
  const { input, output, end } = asFlow(ref.draft)
  const parent = graph.edges.find((e) => e.target === n.id)?.source
  if (!parent) throw Error('子工作流尚未连接输入')
  const upstream = upstreamInputs(graph, n.id)
  const ids = new Map([
    [input.id, parent],
    [output.id, n.id],
  ])
  const children = clean(ref.draft).nodes.filter((child) => !ids.has(child.id))
  if (graph.nodes.length + children.length > 500) throw Error('子工作流展开超过 500 个单元')
  function remap(key: string) {
    if (!key.startsWith('[')) return key
    const [id, name] = JSON.parse(key)
    return JSON.stringify([id === input.id ? upstream[0] : id, name])
  }
  for (const child of children) {
    const id = JSON.stringify([n.id, child.id])
    if (graph.nodes.some((item) => item.id === id)) throw Error('子工作流单元标识重复')
    ids.set(child.id, id)
    child.id = id
    child.position = {
      x: n.position.x + child.position.x - input.position.x - 356,
      y: n.position.y + child.position.y - input.position.y,
    }
    const p = child.data.processing
    if (p?.selected) p.selected = p.selected.map(remap)
    if (p?.targetKey) p.targetKey = remap(p.targetKey)
    if (child.data.preview)
      child.data.preview = child.data.preview.map((item) => ({ ...item, order: item.order?.map(remap) }))
    for (const { group } of groupItems(child.data)) {
      if (group.inputIds?.includes(input.id)) group.inputIds = [...upstream]
      if (group.picks)
        group.picks = group.picks.flatMap<string | [string, string]>((v) =>
          typeof v === 'string' || v[0] !== input.id
            ? [v]
            : upstream.map((id) => [id, v[1]] as [string, string]),
        )
    }
  }
  const tail = ids.get(end.source)!
  const shift = Math.max(0, ...children.map((c) => c.position.x - n.position.x))
  return {
    nodes: [
      ...graph.nodes
        .filter((item) => !detach || item.id !== n.id)
        .map((item) =>
          detach && item.position.x > n.position.x
            ? { ...item, position: { ...item.position, x: item.position.x + shift } }
            : item,
        ),
      ...children,
    ],
    edges: [
      ...graph.edges
        .filter((e) => e.target !== n.id)
        .map((e) => (detach && e.source === n.id ? link(tail, e.target) : e)),
      ...ref.draft.edges
        .filter((e) => !detach || e.target !== output.id)
        .map((e) => link(ids.get(e.source)!, ids.get(e.target)!, e.sourceHandle, e.targetHandle)),
    ],
  }
}

export function expandFlows(graph: Graph) {
  const errors = new Map<string, string>()
  let current = graph
  const pending = graph.nodes.filter((n) => n.data.kind === 'subflow')
  for (const n of pending) {
    if (n.data.option === '停用') continue
    try {
      const prev = current
      current = expandOne(current, n)
      pending.push(...current.nodes.slice(prev.nodes.length).filter((c) => c.data.kind === 'subflow'))
    } catch (error) {
      errors.set(n.id, (error as Error).message)
    }
  }
  return { ...current, errors }
}
