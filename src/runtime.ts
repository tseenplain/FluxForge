/// <reference types="vite/client" />
import { groupItems } from './groupLayout'
import { create } from 'zustand'
import {
  current,
  useEditor,
  newWorkspaceId,
  openWorkspace,
  projectDraft,
  createProject,
  deleteProject,
  saveWorkspace,
} from './editor'
import { identify, nodeSource, type Plan } from './workflowImport'
import { Invalid, limit, subscriptionAddress } from './codec'
import { simulate, exportFile, type Results, type Source, type Sources, type Cache } from './simulate'

const cache: Cache = new Map()
// Source text never enters the persistent canvas draft; the current tab
// can restore them on refresh without fetching subscriptions again.
type Loaded = { text: string; workflow: boolean }
const loadedText = new WeakMap<Source, Loaded>()
const sessionKey = 'fluxforge.session.inputs.v1'
let sourceTimer: number | undefined
let storageWarned = false
type Runtime = { sources: Sources; results: Results; paused: boolean; running: boolean }
export const useRuntime = create<Runtime>(() => ({
  sources: new Map(),
  results: simulate(current(), new Map(), cache),
  paused: false,
  running: false,
}))
const get = useRuntime.getState
const set = useRuntime.setState
const inactive = new Map<string, Sources>()
window.addEventListener('storage', (event) => {
  if (event.key && event.newValue === null && event.storageArea === localStorage) {
    inactive.delete(event.key)
    scheduleSources()
  }
})
export function manageProject(action: 'create' | 'delete', value: string) {
  if (get().running || [...get().sources.values()].some((source) => source.busy))
    return '请等待当前运行或导入完成'
  try {
    if (action === 'create') createProject(value)
    else {
      deleteProject(value)
      inactive.delete(value)
      scheduleSources()
    }
  } catch (error) {
    if (error instanceof DOMException) return '本地存储操作失败，请检查浏览器存储权限和可用空间'
    return error instanceof Error ? error.message : '工程操作失败'
  }
  current().show(action === 'create' ? '已创建工程 · ' + current().title : '已删除工程')
  return ''
}
export function switchWorkflow(id: string) {
  if (get().running || [...get().sources.values()].some((s) => s.busy))
    return current().show('请等待当前导入完成')
  openWorkspace(id)
}
export function importWorkflow(plan: Plan, text: string) {
  if (plan.skipped || get().running || [...get().sources.values()].some((s) => s.busy)) return false
  const id = newWorkspaceId()
  if (plan.source) {
    loadedText.set(plan.source, { text, workflow: true })
    inactive.set(id, new Map([['input', plan.source]]))
  }
  openWorkspace(id, plan.draft)
  current().show('已创建工作流 · ' + plan.draft.title)
  return true
}
function calculate(target?: string, force = false) {
  const { sources, paused } = get()
  set({ results: simulate(current(), sources, cache, target, !force && paused) })
}
useEditor.subscribe((s, old) => {
  if (s.workspace !== old.workspace) {
    if (projectDraft(old.workspace)) inactive.set(old.workspace, get().sources)
    else inactive.delete(old.workspace)
    cache.clear()
    const sources = inactive.get(s.workspace) ?? new Map()
    inactive.delete(s.workspace)
    set({ sources, results: simulate(s, sources, cache) })
    return
  }
  if (s.nodes === old.nodes && s.edges === old.edges) return
  const sources = new Map(get().sources)
  for (const [id, v] of sources)
    if (!s.nodes.some((n) => n.id === id && n.data.option === v.mode)) sources.delete(id)
  if (sources.size !== get().sources.size) set({ sources })
  calculate()
})
function put(id: string, source: Source) {
  set({ sources: new Map(get().sources).set(id, source) })
  calculate()
}
export function changeInput(id: string, mode: string, raw: string) {
  put(id, { mode, raw })
}
export function decodeInputAddress(id: string, raw: string, announce = true) {
  try {
    const address = subscriptionAddress(raw)
    if (address !== raw.trim()) {
      changeInput(id, '订阅链接', address)
      if (announce) current().show('已解析 Base64 订阅地址')
    }
    return address
  } catch (e) {
    if (announce) current().show(e instanceof Invalid ? e.message : '订阅地址解析失败')
    return ''
  }
}
function parsedSource(mode: string, raw: string, text: string, workflow = false): Source {
  if (workflow) {
    const plan = identify(text, mode, raw)
    if (!plan.source || plan.skipped) throw new Invalid(plan.skipped || '请导入节点配置')
    loadedText.set(plan.source, { text, workflow: true })
    return plan.source
  }
  const source = nodeSource(text, mode, raw)
  loadedText.set(source, { text, workflow: false })
  return source
}

function persistSources() {
  const all = new Map(inactive).set(current().workspace, get().sources)
  const entries = Array.from(all).flatMap(([workspace, sources]) =>
    Array.from(sources, ([id, source]) => {
      const loaded = loadedText.get(source)
      return {
        workspace,
        id,
        mode: source.mode,
        raw: source.raw,
        text: loaded?.text === source.raw ? undefined : loaded?.text,
        parsed: !!source.rows && !!loaded,
        workflow: loaded?.workflow,
        error: source.error,
      }
    }).filter((entry) => entry.raw || entry.parsed),
  )
  try {
    if (entries.length) sessionStorage.setItem(sessionKey, JSON.stringify({ entries }))
    else sessionStorage.removeItem(sessionKey)
    storageWarned = false
    return true
  } catch {
    // Never resurrect an earlier snapshot after an edit or source deletion.
    try { sessionStorage.removeItem(sessionKey) } catch { /* unavailable */ }
    if (!storageWarned) {
      storageWarned = true
      current().show('浏览器临时存储失败，刷新后可能需要重新导入')
    }
    return false
  }
}
function scheduleSources() {
  window.clearTimeout(sourceTimer)
  sourceTimer = window.setTimeout(persistSources, 180)
}
export function manualSave() {
  window.clearTimeout(sourceTimer)
  const canvas = saveWorkspace()
  const sources = persistSources()
  current().show(canvas && sources ? '已手动保存工程和本页数据源' : '部分保存失败，请检查浏览器存储空间')
}
useRuntime.subscribe((s, old) => {
  if (s.sources !== old.sources) scheduleSources()
})
window.addEventListener('pagehide', () => {
  window.clearTimeout(sourceTimer)
  persistSources()
})

try {
  const legacyKey = 'fluxforge.dev.reload'
  const saved = sessionStorage.getItem(sessionKey)
  const legacy = sessionStorage.getItem(legacyKey)
  sessionStorage.removeItem(legacyKey)
  if (saved || legacy) {
    const restored = JSON.parse(saved ?? legacy!)
    const entries = (!saved && Date.now() - restored.time >= 60000) ? [] : restored.entries
    const sources: Sources = new Map()
    if (Array.isArray(entries)) {
      for (const { workspace = current().workspace, id, mode, raw, text, parsed, workflow, error } of entries) {
        const active = workspace === current().workspace
        const draft = active ? current() : projectDraft(workspace)
        if (typeof raw !== 'string' || !draft?.nodes.some((n) => n.id === id && n.data.kind === 'input' && n.data.option === mode)) continue
        const target = active ? sources : (inactive.get(workspace) ?? new Map())
        if (!active) inactive.set(workspace, target)
        try {
          const source: Source = parsed
            ? parsedSource(mode, raw, text ?? raw, workflow ?? draft.nodes.some((n) => groupItems(n.data).some((item) => item.group.origin)))
            : { mode, raw, error }
          target.set(id, source)
        } catch (e) {
          target.set(id, { mode, raw, error: e instanceof Invalid ? e.message : '请重新导入' })
        }
      }
    }
    if (sources.size) {
      set({ sources })
      calculate()
      current().show('已恢复本页 ' + sources.size + ' 路数据源')
    }
    persistSources()
  }
} catch {
  current().show('浏览器临时数据源恢复失败，请重新导入')
}

export async function readInput(mode: string, raw: string, file?: File, signal?: AbortSignal) {
  let text = raw
  if (file) {
    if (file.size > limit) throw new Invalid('文件超过 1 MiB 限制')
    text = await file.text()
  } else if (mode === '订阅链接') {
    const address = subscriptionAddress(text)
    const resp = await fetch('/api/v1/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-FluxForge': 'local' },
      body: JSON.stringify({ url: address }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(16000)]) : AbortSignal.timeout(16000),
    })
    if (!resp.ok) {
      if ([400, 403, 422, 429].includes(resp.status))
        throw new Invalid((await resp.text()).trim().slice(0, 80))
      throw new Invalid('导入服务不可用，请检查 Go 或 Docker Compose 服务')
    }
    if (!resp.headers.get('Content-Type')?.startsWith('text/plain')) throw new Invalid('导入服务未连接')
    text = await resp.text()
  }
  return text
}
export async function loadSource(id: string, file?: File) {
  const mode = current().nodes.find((n) => n.id === id)?.data.option
  if (!mode || mode.startsWith('示例')) return
  const old = get().sources.get(id)
  if (old?.busy && !file) return
  let raw = file ? '' : (old?.raw ?? '')
  if (mode === '订阅链接') {
    const address = decodeInputAddress(id, raw)
    if (!address) return
    raw = address
  }
  const task = { mode, raw, busy: true }
  put(id, task)
  try {
    const text = await readInput(mode, task.raw, file)
    if (get().sources.get(id) !== task) return
    const source = parsedSource(
      mode,
      file ? text : task.raw,
      text,
      current().nodes.some((n) => groupItems(n.data).some((item) => item.group.origin)),
    )
    put(id, source)
    if (get().paused) calculate(id)
    current().show('已导入 ' + source.rows!.length + ' 条节点记录')
  } catch (e) {
    if (get().sources.get(id) !== task) return
    const error = e instanceof Invalid ? e.message : '导入失败，请检查来源或本机服务'
    put(id, { mode, raw: task.raw, error })
    current().show(error)
  }
}
export function pause() {
  set({ paused: !get().paused })
  calculate()
}
export function single(id: string) {
  calculate(id)
  if (!get().paused) calculate()
  current().show(get().results.get(id)?.issue || '单步运行完成')
}
export async function run() {
  if (get().running) return
  set({ running: true })
  try {
    const { nodes } = current()
    const pending = nodes.filter(
      (n) => n.data.kind === 'input' && !n.data.option.startsWith('示例') && !get().sources.get(n.id)?.rows,
    )
    for (const n of pending) if (get().sources.get(n.id)?.raw) await loadSource(n.id)
    calculate(undefined, true)
    const outputs = current().nodes.filter((n) => n.data.kind === 'output')
    const count = outputs.filter((n) => !get().results.get(n.id)?.issue).length
    current().show(
      !outputs.length
        ? '请添加输出节点'
        : count === outputs.length
          ? '运行完成 · ' + count + ' 个输出节点'
          : '部分输出未就绪，请查看运行日志',
    )
  } finally {
    set({ running: false })
  }
}
export function download(id: string) {
  const node = current().nodes.find((n) => n.id === id && n.data.kind === 'output')
  const result = get().results.get(id)
  if (!node || !result || result.issue) return current().show('请先完成工作流运行')
  if (result.sample) return current().show('请点击节点输入，导入真实节点后下载')
  const sing = node.data.option === 'Sing-box'
  const file = exportFile(result, node.data.option)
  const url = URL.createObjectURL(new Blob([file], { type: sing ? 'application/json' : 'application/yaml' }))
  const a = document.createElement('a')
  a.href = url
  a.download = sing ? 'fluxforge-sing-box.json' : 'fluxforge-mihomo.yaml'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
  current().show('已生成 ' + result.after.length + ' 条配置，请妥善保管文件')
}
