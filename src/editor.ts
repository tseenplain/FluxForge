import { create } from 'zustand'
import { attachImportedDns, exampleProject, type ProjectTemplate } from './model.ts'
import { applyNodeChanges, applyEdgeChanges } from '@xyflow/react'
import type { NodeChange, EdgeChange, XYPosition, Viewport } from '@xyflow/react'
import { clean, connectionError, continuation, continueList, groupOffset, initial, link, nextListName, restore, step, storageKey, width, gap } from './model.ts'
import type { Data, Draft, Graph, Kind, Step } from './model.ts'
import { groupItems, groupPatch, listOffset, stepName, type GroupFocus } from './groupLayout.ts'

const prefix = storageKey + '.workflow.'
const activeKey = 'ff-current-workflow'
const projects = new Map<string, Draft>()
function labelLists(draft: Draft): Draft {
  const occupied = new Set(draft.nodes.flatMap((n) => n.data.kind === 'group' && n.data.listName ? [n.data.listName] : []))
  let changed = false
  const assigned = new Set<string>()
  const nodes = draft.nodes.map((n) => {
    if (n.data.kind !== 'group') return n
    if (n.data.listName && !assigned.has(n.data.listName)) {
      assigned.add(n.data.listName)
      return n
    }
    let index = 1
    let name = '代理组列表'
    while (occupied.has(name) || assigned.has(name)) name = '代理组列表' + ++index
    occupied.add(name)
    assigned.add(name)
    changed = true
    return { ...n, data: { ...n.data, listName: name } }
  })
  return changed ? { ...draft, nodes } : draft
}
export const projectDraft = (id: string) => projects.get(id)
let selected = storageKey
function loadProjects() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key !== storageKey && !key.startsWith(prefix)) continue
      try {
        projects.set(key, labelLists(restore(localStorage.getItem(key)!)))
      } catch {
        continue
      }
    }
    const active = sessionStorage.getItem(activeKey) ?? localStorage.getItem(activeKey)
    if (active && projects.has(active)) selected = active
  } catch {
    /* local storage is optional */
  }
}
loadProjects()
if (!projects.size) projects.set(storageKey, initial())
if (!projects.has(selected)) selected = projects.keys().next().value!
const original = projects.get(selected)!
export function projectList() {
  return [...projects].map(([id, draft]) => ({
    id,
    title: id === current().workspace ? current().title : draft.title,
  }))
}
type Menu = { x: number; y: number; id?: string }
type Editor = Graph & {
  workspace: string
  title: string
  viewport?: Viewport
  undo: Graph[]
  redo: Graph[]
  menu?: Menu
  inspect?: string
  library: boolean
  insert?: string
  toast: string
  clipboard?: Graph
  fit: number
  saved: boolean
  changeNodes: (changes: NodeChange<Step>[]) => void
  changeEdges: (changes: EdgeChange[]) => void
  checkpoint: () => void
  history: (direction: 'undo' | 'redo') => void
  edit: (id: string, data: Partial<Data>, connectFrom?: string) => void
  connect: (source: string, target: string, sourceHandle?: string | null, targetHandle?: string | null) => void
  groupFocus?: GroupFocus
  appendGroup: (id: string) => void
  appendGroupList: (id: string) => void
  moveGroup: (id: string, from: number, to: number, target?: string) => void
  add: (kind: Kind, position?: XYPosition, processing?: Data['processing'], flow?:Data['flow']) => void
  copy: () => void
  paste: () => void
  remove: () => void
  show: (message: string) => void
}
const unselect = <T extends { selected?: boolean }>(item: T) => ({ ...item, selected: false })
const genId = () => crypto.randomUUID()
let timer: number
export const useEditor = create<Editor>((set, get) => ({
  ...original,
  workspace: selected,
  undo: [],
  redo: [],
  library: false,
  toast: '',
  saved: true,
  fit: 0,
  show: (toast) => {
    window.clearTimeout(timer)
    set({ toast })
    timer = window.setTimeout(() => set({ toast: '' }), 3000)
  },
  changeNodes: (changes) => set((s) => ({ nodes: applyNodeChanges(changes, s.nodes) })),
  changeEdges: (changes) => set((s) => ({ edges: applyEdgeChanges(changes, s.edges) })),
  checkpoint: () => set((s) => ({ undo: [...s.undo.slice(-69), clean(s)], redo: [] })),
  history: (direction) => {
    const s = get()
    const stack = s[direction],
      previous = stack.at(-1)
    if (!previous) return
    const other = direction === 'undo' ? 'redo' : 'undo'
    set({
      ...previous,
      [direction]: stack.slice(0, -1),
      [other]: [...s[other], clean(s)],
      inspect: undefined,
      groupFocus: undefined,
      menu: undefined,
      insert: undefined,
      library: false,
    })
  },
  edit: (id, data, connectFrom) => {
    // 接入新来源和修改当前代理组作为一次操作撤销。
    if (connectFrom) {
      const error = connectionError(get(), connectFrom, id)
      if (error) return get().show(error)
    }
    get().checkpoint()
    set((s) => ({
      edges: connectFrom ? [...s.edges, link(connectFrom, id)] : s.edges,
      nodes: s.nodes.map((n) => {
        if (n.id !== id) return n
        const next = { ...n.data, ...data }
        const dy = listOffset(groupItems(n.data).length) - listOffset(groupItems(next).length)
        return { ...n, data: next, position: dy ? { ...n.position, y: n.position.y + dy } : n.position }
      }),
    }))
  },
  connect: (source, target, sourceHandle, targetHandle) => {
    const s = get(),
      error = connectionError(s, source, target, sourceHandle, targetHandle)
    if (error) return s.show(error)
    s.checkpoint()
    const edge = link(source, target, sourceHandle, targetHandle)
    const nodes = continuation(edge)
      ? s.nodes.map((n) => [source, target].includes(n.id) && !n.data.listName
        ? { ...n, data: { ...n.data, listName: stepName(n.data) } }
        : n)
      : s.nodes
    set({ nodes, edges: [...s.edges, edge] })
  },
  appendGroup: (id) => {
    const s = get()
    const node = s.nodes.find((n) => n.id === id)
    if (node?.data.kind !== 'group') return
    const items = groupItems(node.data)
    const used = new Set(s.nodes.flatMap((n) => groupItems(n.data).map((g) => g.name)))
    let index = groupOffset(s, id) + items.length + 1
    while (used.has('代理组 ' + index)) index++
    const item = step('group', id, node.position).data
    s.edit(id, {
      ...groupPatch([...items, { name: '代理组 ' + index, option: item.option, group: item.group! }]),
      ...(node.data.emptyGroupList ? { emptyGroupList: false } : {}),
    })
    focusGroup(id, items.length)
  },
  appendGroupList: (id) => {
    const s = get()
    const node = s.nodes.find((n) => n.id === id)
    if (!node || node.data.kind !== 'group') return
    const newId = genId()
    const added = step('group', newId, { x: node.position.x, y: node.position.y + 370 })
    const names = new Set(s.nodes.flatMap((n) => groupItems(n.data).map((g) => g.name)))
    let number = groupOffset(s, id) + groupItems(node.data).length + 1
    while (names.has('代理组 ' + number)) number++
    added.data.name = '代理组 ' + number
    added.data.listName = nextListName(s.nodes)
    const descendants = new Set<string>()
    let tail = id
    for (;;) {
      const edge = s.edges.find((e) => e.source === tail && continuation(e))
      if (!edge || descendants.has(edge.target)) break
      descendants.add(edge.target)
      tail = edge.target
    }
    const stationary = s.nodes.filter((n) => !descendants.has(n.id))
    while (stationary.some((n) => Math.abs(n.position.x - added.position.x) < width && Math.abs(n.position.y - added.position.y) < 310))
      added.position.y += 370
    const next = s.nodes.find((n) => n.id === s.edges.find((e) => e.source === id && continuation(e))?.target)
    const shift = next ? Math.max(370, added.position.y + 370 - next.position.y) : 0
    const nodes = s.nodes.map((n) => ({
      ...unselect(n),
      ...(n.id === id ? { data: { ...n.data, listName: stepName(n.data) } } : {}),
      ...(descendants.has(n.id) ? { position: { ...n.position, y: n.position.y + shift } } : {}),
    }))
    // Route existing downstream processing through the new list, retaining their order.
    const edges = s.edges.map((e) => e.source === id
      ? link(newId, e.target, e.sourceHandle, e.targetHandle)
      : unselect(e))
    edges.push(continueList(id, newId))
    s.checkpoint()
    set({
      nodes: [...nodes, { ...added, selected: true }],
      edges,
      inspect: newId,
      groupFocus: { id: newId, index: 0 },
      library: false,
      insert: undefined,
      fit: s.fit + 1,
    })
  },
  moveGroup: (id, from, to, target = id) => {
    const s = get()
    const sourceNode = s.nodes.find((n) => n.id === id)
    const targetNode = s.nodes.find((n) => n.id === target)
    if (sourceNode?.data.kind !== 'group' || targetNode?.data.kind !== 'group') return
    const sourceItems = groupItems(sourceNode.data)
    const same = id === target
    const targetItems = same ? sourceItems : groupItems(targetNode.data)
    if (
      !Number.isInteger(from) || !Number.isInteger(to) ||
      from < 0 || from >= sourceItems.length || to < 0 || to > targetItems.length
    ) return
    const index = same ? Math.min(to, sourceItems.length - 1) : to
    if (same && index === from) return
    const moved = sourceItems.splice(from, 1)[0]
    targetItems.splice(index, 0, moved)
    const changed = new Map([[id, sourceItems], [target, targetItems]])
    // A move is one history action, even when two different lists change.
    s.checkpoint()
    set({
      nodes: s.nodes.map((n) => {
        const items = changed.get(n.id)
        if (!items) return n
        const data = {
          ...n.data,
          ...groupPatch(items),
          listOrderEdited: true,
          ...(items.length && n.data.emptyGroupList ? { emptyGroupList: false } : {}),
        }
        const dy = listOffset(groupItems(n.data).length) - listOffset(items.length)
        return { ...n, data, position: dy ? { ...n.position, y: n.position.y + dy } : n.position }
      }),
    })
    focusGroup(target, index)
  },
  add: (kind, position, processing, flow) => {
    const s = get()
    let nodes = s.nodes.map(unselect),
      edges = s.edges.map(unselect)
    // 从单元库点击添加时，优先接在选中的输出或唯一输出前；拖放仍按鼠标位置创建。
    const outputs = s.nodes.filter((n) => n.data.kind === 'output')
    const output = outputs.find((n) => n.selected) ?? (outputs.length === 1 ? outputs[0] : undefined)
    const between =
      edges.find((e) => e.id === s.insert) ??
      (['rule','rename','chain','dns','basic','condition','subflow'].includes(kind) && !position && output ? edges.find((e) => e.target === output.id) : undefined)
    const from = nodes.find((n) => n.id === between?.source)
    const to = nodes.find((n) => n.id === between?.target)
    const id = genId()
    if (kind === 'group' && !position) {
      const lists = nodes.filter((n) => n.data.kind === 'group')
      const existing = between
        ? from?.data.kind === 'group' && edges.filter((e) => e.source === from.id).length === 1
          ? from
          : to?.data.kind === 'group'
            ? to
            : undefined
        : (s.nodes.find((n) => n.selected && n.data.kind === 'group') ??
          (lists.length === 1 ? lists[0] : undefined))
      if (existing) return s.appendGroup(existing.id)
    }
    if (between && from && to) {
      if (continuation(between)) return s.show('承接连线请使用添加代理组列表')
      if (kind === 'input' || kind === 'output') return s.show('连线中间只能插入处理单元')
      const left = from.position.x + width + gap
      const shift = Math.max(0, left + width + gap - to.position.x)
      nodes = nodes.map((n) =>
        n.position.x >= to.position.x && n.id !== from.id
          ? { ...n, position: { ...n.position, x: n.position.x + shift } }
          : n,
      )
      position = {
        x: left,
        y:
          (from.position.y +
            listOffset(groupItems(from.data).length) +
            to.position.y +
            listOffset(groupItems(to.data).length)) /
            2 -
          (kind === 'group' ? listOffset(1) : 0),
      }
      // 替换原连线位置，避免插入处理单元后改变多路输入的优先顺序。
      edges = edges
        .flatMap((e) => (e.id === between.id ? [link(from.id, id), link(id, to.id)] : [e]))
        .map(unselect)
    }
    const p = position ?? {
      x: kind === 'input' ? 0 : kind === 'output' ? 2 * (width + gap) : width + gap,
      y: 0,
    }
    while (nodes.some((n) => Math.abs(n.position.x - p.x) < width + 10 && Math.abs(n.position.y - p.y) < 180))
      p.y += 214
    const added = step(kind, id, p)
    if (processing) added.data.processing = processing
    if (flow) added.data.flow=flow
    const count = nodes.filter((n) => n.data.kind === kind).length
    if (count) added.data.name += ' ' + (count + 1)
    if (kind === 'group') {
      added.data.listName = nextListName(nodes)
      let suffix = 2
      while (nodes.some((n) => groupItems(n.data).some((g) => g.name === added.data.name)))
        added.data.name = '代理组 ' + suffix++
    }
    s.checkpoint()
    const withAdded = [...nodes, { ...added, selected: true }]
    set({
      nodes: withAdded,
      groupFocus: kind === 'group' ? { id, index: 0 } : undefined,
      edges,
      library: false,
      insert: undefined,
      fit: s.fit + 1,
      inspect: ['group','rule','rename','chain','dns','basic','condition','subflow'].includes(kind) ? id : undefined,
    })
  },
  copy: () => {
    const s = get(),
      nodes = s.nodes.filter((n) => n.selected)
    if (!nodes.length) return s.show('请先选择节点')
    const ids = new Set(nodes.map((n) => n.id))
    set({
      clipboard: clean({ nodes, edges: s.edges.filter((e) => ids.has(e.source) && ids.has(e.target)) }),
    })
    s.show('已复制 ' + nodes.length + ' 个节点')
  },
  paste: () => {
    const s = get(),
      clip = s.clipboard
    if (!clip) return s.show('请先复制画布中的节点')
    const ids = new Map(clip.nodes.map((n) => [n.id, genId()]))
    let dy = 210
    while (
      clip.nodes.some((n) =>
        s.nodes.some(
          (a) =>
            Math.abs(n.position.x - a.position.x) < width && Math.abs(n.position.y + dy - a.position.y) < 180,
        ),
      )
    )
      dy += 210
    const usedListNames = new Set(s.nodes.filter((n) => n.data.kind === 'group').map((n) => stepName(n.data)))
    const nodes = clean(clip).nodes.map((n) => {
      function remap(key: string) {
        if (!key.startsWith('[')) return key
        try {
          const [id, name] = JSON.parse(key)
          return JSON.stringify([ids.get(id) ?? id, name])
        } catch { return key }
      }
      if (n.data.processing?.selected) n.data.processing.selected = n.data.processing.selected.map(remap)
      if (n.data.processing?.targetKey) n.data.processing.targetKey = remap(n.data.processing.targetKey)
      if (n.data.preview) n.data.preview = n.data.preview.map(p => ({...p,order:p.order?.map(remap)}))
      if (n.data.kind === 'group') {
        let i = 1
        let label = '代理组列表'
        while (usedListNames.has(label)) label = '代理组列表' + ++i
        usedListNames.add(label)
        n.data.listName = label
      }
      for (const { group } of groupItems(n.data)) {
        if (group.inputIds) group.inputIds = group.inputIds.map((id) => ids.get(id) ?? id)
        if (group.picks)
          group.picks = group.picks.map((pick) =>
            typeof pick === 'string' ? pick : [ids.get(pick[0]) ?? pick[0], pick[1]],
          )
      }
      return {
        ...n,
        id: ids.get(n.id)!,
        selected: true,
        position: { x: n.position.x, y: n.position.y + dy },
      }
    })
    const edges = clip.edges.map((e) => link(ids.get(e.source)!, ids.get(e.target)!, e.sourceHandle, e.targetHandle))
    s.checkpoint()
    set({
      nodes: [...s.nodes.map(unselect), ...nodes],
      edges: [...s.edges.map(unselect), ...edges],
      fit: s.fit + 1,
      inspect: undefined,
      groupFocus: undefined,
    })
  },
  remove: () => {
    const s = get(),
      ids = new Set(s.nodes.filter((n) => n.selected).map((n) => n.id))
    if (!ids.size && !s.edges.some((e) => e.selected)) return
    s.checkpoint()
    set({
      nodes: s.nodes.filter((n) => !ids.has(n.id)),
      edges: s.edges.filter((e) => !e.selected && !ids.has(e.source) && !ids.has(e.target)),
      inspect: undefined,
      groupFocus: undefined,
    })
  },
}))

export const update = useEditor.setState
export const current = useEditor.getState
export function dismiss() {
  update({ inspect: undefined, groupFocus: undefined, menu: undefined, library: false, insert: undefined })
}
export function inspectNode(id: string, index = 0) {
  const node = current().nodes.find((n) => n.id === id)
  const groupFocus = node?.data.kind === 'group' ? { id, index } : undefined
  update({ inspect: id, groupFocus, library: false, insert: undefined, menu: undefined })
}
export function focusGroup(id: string, index: number) {
  select(id)
  inspectNode(id, index)
}
export function select(id: string) {
  update((s) => ({
    nodes: s.nodes.map((n) => ({ ...n, selected: n.id === id })),
    edges: s.edges.map(unselect),
  }))
}

let saveTimer: number
function persist() {
  const s = current()
  const draft = { ...clean(s), title: s.title, viewport: s.viewport }
  projects.set(s.workspace, draft)
  try {
    localStorage.setItem(s.workspace, JSON.stringify(draft))
    update({ saved: true })
    return true
  } catch {
    update({ saved: false })
    return false
  }
}
export function saveWorkspace() {
  clearTimeout(saveTimer)
  return persist()
}
useEditor.subscribe((s, prev) => {
  if (
    s.nodes !== prev.nodes ||
    s.edges !== prev.edges ||
    s.title !== prev.title ||
    s.viewport !== prev.viewport
  ) {
    clearTimeout(saveTimer)
    saveTimer = window.setTimeout(persist, 180)
  }
})
window.addEventListener('pagehide', persist)

const histories = new Map<string, Pick<Editor, 'undo' | 'redo'>>()
export function newWorkspaceId() {
  return prefix + genId()
}
export function upgradeDnsCard(workspace:string,inputId:string) {
  const draft=projects.get(workspace)
  if (!draft) return
  const next=attachImportedDns(draft,inputId)
  if(next===draft)return
  localStorage.setItem(workspace,JSON.stringify(next))
  projects.set(workspace,next)
  if(current().workspace===workspace)update({...next,viewport:undefined,fit:current().fit+1})
}

export function createProject(title: string,template:ProjectTemplate='simple') {
  const draft = { ...exampleProject(template), title: title.trim() }
  if (!draft.title || draft.title.length > 36) throw Error('工程名称请填写 1 至 36 个字符')
  const id = newWorkspaceId()
  // 先写入新草稿，存储空间不足时允许用户留在原工程重试。
  localStorage.setItem(id, JSON.stringify(draft))
  openWorkspace(id, draft)
}

export function deleteProject(id: string) {
  if (!projects.has(id)) throw Error('找不到该工程')
  // 最后一个工程先准备好接替它的新草稿，再删除旧记录。
  if (projects.size === 1) createProject('未命名工程')
  localStorage.removeItem(id)
  projects.delete(id)
  histories.delete(id)
  if (current().workspace === id) openWorkspace(projects.keys().next().value!)
}
export function openWorkspace(id: string, draft = projects.get(id)) {
  const s = current()
  if (!draft || s.workspace === id) return
  draft = labelLists(draft)
  clearTimeout(saveTimer)
  if (projects.has(s.workspace)) {
    persist()
    histories.set(s.workspace, { undo: s.undo, redo: s.redo })
  }
  projects.set(id, draft)
  try {
    sessionStorage.setItem(activeKey, id)
    localStorage.setItem(activeKey, id)
  } catch {
    /* keep in memory */
  }
  dismiss()
  update({
    ...draft,
    viewport: draft.viewport,
    workspace: id,
    clipboard: undefined,
    ...(histories.get(id) ?? { undo: [], redo: [] }),
    fit: draft.viewport ? 0 : s.fit + 1,
    toast: '',
  })
  persist()
}

// 在其他标签页删除时也应移出工程，防止离开页面时重新保存旧草稿。
window.addEventListener('storage', (event) => {
  const key = event.key
  if (event.storageArea !== localStorage || !key || (key !== storageKey && !key.startsWith(prefix))) return
  if (event.newValue === null) {
    projects.delete(key)
    histories.delete(key)
    if (current().workspace === key) {
      const next = projects.keys().next().value
      if (next) openWorkspace(next)
      else createProject('未命名工程')
    }
  } else if (key !== current().workspace) {
    try {
      projects.set(key, labelLists(restore(event.newValue)))
    } catch {
      return
    }
  }
  update({})
})
