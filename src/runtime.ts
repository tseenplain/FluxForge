/// <reference types="vite/client" />
import { groupItems } from './groupLayout'
import { inputRow } from './simulate'
import { openInputs, writeInputs } from './projectStorage'
import { refreshRows, editFields } from './refresh'
import { checkDialers } from './simulate'
import { nodeNames, type PreviewLayout } from './groups'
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
  upgradeDnsCard,
} from './editor'
import type { Plan } from './workflowImport'
import { clean, restore, type Draft, type ProjectTemplate } from './model'
import { library, resolveLive } from './templates'
import { loadedText, parsedSource, followRelays, type Loaded } from './sourceState'
import { Invalid, limit, parseSource, subscriptionAddress, type RowEdit } from './codec'
import {
  simulate,
  exportFile,
  modifyRow,
  hasDialerReference,
  changeRows,
  restoreRows,
  project,
  copyRows,
  type Row,
  type Results,
  type Source,
  type Sources,
  type Cache,
} from './simulate'

let cache: Cache = new Map()
// 画布不含原始订阅。数据库按工程保存数据源及用户修改。
const sessionKey = 'fluxforge.session.inputs.v1'
type Runtime = {
  sources: Sources
  results: Results
  paused: boolean
  running: boolean
  storageFailed?: boolean
}
export const useRuntime = create<Runtime>(() => ({
  sources: new Map(),
  results: simulate(current(), new Map(), cache),
  paused: false,
  running: false,
}))
const get = useRuntime.getState
const set = useRuntime.setState
const inactive = new Map<string, Sources>()
let switching = false
window.addEventListener('storage', (event) => {
  if (event.key && event.newValue === null && event.storageArea === localStorage) {
    inactive.delete(event.key)
    if (event.key.startsWith('fluxforge.editor.v1')) void persistSources(event.key, new Map())
  }
})
export function manageProject(
  action: 'create' | 'delete',
  value: string,
  template: ProjectTemplate = 'simple',
) {
  if (get().running || [...get().sources.values()].some((source) => source.busy))
    return '请等待当前运行或导入完成'
  try {
    if (action === 'create') createProject(value, template)
    else {
      deleteProject(value)
      inactive.delete(value)
      void persistSources(value, new Map())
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
    loadedText.set(plan.source, { text, workflow: true, edits: [], importedDns: plan.source.importedDns })
    inactive.set(id, new Map([['input', plan.source]]))
  }
  openWorkspace(id, plan.draft)
  void persistSources(id, get().sources)
  current().show('已创建工作流 · ' + plan.draft.title)
  return true
}
// 快捷模式先完整试算，只有全部输入可用才创建新工程，原工程不受影响。
export async function startTemplate(draft: Draft, values: Record<string, string>, signal: AbortSignal) {
  const state = current()
  if (get().running || [...get().sources.values()].some((s) => s.busy)) throw Error('请等待运行或导入完成')
  const next = resolveLive(restore(JSON.stringify(draft)), library())
  const sources: Sources = new Map()
  const inputs = next.nodes.filter((n) => n.data.kind === 'input')
  const quick = inputs.some((n) => values[n.id]?.trim())
  if (quick) {
    if (inputs.some((n) => !values[n.id]?.trim())) throw Error('请填写全部节点输入，或全部留空仅创建画布')
    for (const n of inputs) {
      const value = values[n.id].trim()
      const remote = /^https?:\/\/\S+$/i.test(value)
      const mode = remote ? '订阅链接' : '节点文本'
      const text = await readInput(mode, value, undefined, signal)
      n.data.option = mode
      const workflow = next.nodes.some((unit) => groupItems(unit.data).some((item) => item.group.origin))
      const keepDns = !!n.data.dnsLinked
      sources.set(n.id, parsedSource(mode, value, text, workflow || keepDns, keepDns))
    }
    const results = simulate(next, sources)
    const failed = next.nodes.find((n) => results.get(n.id)?.issue)
    if (failed) throw Error(failed.data.name + ' · ' + results.get(failed.id)!.issue)
  }
  if (signal.aborted || state.workspace !== current().workspace) return
  const id = newWorkspaceId()
  localStorage.setItem(id, JSON.stringify(next))
  inactive.set(id, sources)
  openWorkspace(id, next)
  await persistSources(id, sources)
  current().show(quick ? '已生成配置，可在输出文件中下载' : '已从模板创建独立工程')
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
    switching = true
    try {
      set({ sources, results: simulate(s, sources, cache) })
    } finally {
      switching = false
    }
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
// 仅发布当前输出实际依赖的分支，排除其他订阅和未连接单元。
export function publicationSnapshot(output: string) {
  const state = current()
  const ids = new Set([output])
  for (const id of ids) for (const edge of state.edges) if (edge.target === id) ids.add(edge.source)
  const graph = clean({
    nodes: state.nodes.filter((n) => ids.has(n.id)),
    edges: state.edges.filter((e) => ids.has(e.target)),
  })
  const inputs = graph.nodes
    .filter((n) => n.data.kind === 'input')
    .map((n) => {
      const source = get().sources.get(n.id)
      const data = source && loadedText.get(source)
      if (!source || !data || source.busy || !source.rows) throw Error('请先完成真实数据源导入')
      return { id: n.id, mode: source.mode, raw: source.raw === data.text ? undefined : source.raw, ...data }
    })
  const result = get().results.get(output)
  if (get().running || !result || result.issue || result.sample) throw Error('请先运行工作流并检查输出')
  return { output, graph: { ...graph, title: state.title }, inputs }
}

type SavedInput = Partial<Loaded> & {
  workspace: string
  id: string
  mode: string
  raw: string
  parsed: boolean
  error?: string
}
function storageError() {
  set({ storageFailed: true })
  current().show('工程数据源未能持久保存，请检查浏览器权限和存储空间')
}

async function persistSources(workspace: string, sources: Sources) {
  const entries: SavedInput[] = []
  for (const [id, source] of sources) {
    const loaded = loadedText.get(source)
    if (!source.raw && !loaded) continue
    entries.push({
      ...loaded,
      workspace,
      id,
      mode: source.mode,
      raw: source.raw,
      error: source.error,
      text: loaded?.text === source.raw ? undefined : loaded?.text,
      parsed: !!source.rows && !!loaded,
    })
  }
  try {
    await writeInputs(workspace, entries)
    if (workspace === current().workspace) set({ storageFailed: false })
    return true
  } catch {
    storageError()
    return false
  }
}
export async function manualSave() {
  const canvas = saveWorkspace()
  const workspace = current().workspace
  const sources = await persistSources(workspace, get().sources)
  if (workspace === current().workspace)
    current().show(
      canvas && sources ? '已保存工程和数据源到当前浏览器' : '部分保存失败，请检查浏览器存储空间',
    )
}

export async function restoreProjects() {
  const sources: Sources = new Map()
  try {
    const entries = (await openInputs<SavedInput>()).flat()
    const existing = new Set(entries.map((entry) => entry.workspace))
    const migrated = new Set<string>()
    const saved = sessionStorage.getItem(sessionKey)
    if (saved) {
      for (const entry of JSON.parse(saved).entries ?? []) {
        if (!existing.has(entry.workspace)) {
          entries.push(entry)
          migrated.add(entry.workspace)
        }
      }
    }
    for (const entry of entries) {
      const { workspace, id, mode, raw, text, parsed, workflow, error } = entry
      const active = workspace === current().workspace
      const draft = active ? current() : projectDraft(workspace)
      if (
        typeof raw !== 'string' ||
        !draft?.nodes.some((n) => n.id === id && n.data.kind === 'input' && n.data.option === mode)
      )
        continue
      const target = active ? sources : (inactive.get(workspace) ?? new Map())
      if (!active) inactive.set(workspace, target)
      try {
        if (!parsed) {
          target.set(id, { mode, raw, error })
          continue
        }
        const base = parsedSource(mode, raw, text ?? raw, workflow)
        base.importedDns = entry.importedDns
        if (entry.importedDns) upgradeDnsCard(workspace, id)
        // 旧会话以当时的显示名称排序，迁移后保留原排序键。
        const previous = new Map(entry.edits)
        const legacyNames =
          saved && !entry.sortNames && migrated.has(workspace)
            ? (entry.kept ?? base.rows!.map((_, i) => i)).map(
                (i, pos) => previous.get(pos)?.name ?? base.rows![i].name,
              )
            : undefined
        const metadata: Loaded = {
          ...loadedText.get(base)!,
          importedDns: entry.importedDns,
          edits: entry.edits ?? [],
          kept: entry.kept,
          added: entry.added,
          sortNames: entry.sortNames ?? legacyNames,
        }
        const source = restoreRows(base, metadata)
        loadedText.set(source, metadata)
        target.set(id, source)
      } catch (e) {
        target.set(id, { mode, raw, error: e instanceof Invalid ? e.message : '请重新导入' })
      }
    }
    if (sources.size) {
      set({ sources })
      calculate()
    }
    const savedAll = await Promise.all(
      [...migrated].map((id) =>
        persistSources(id, id === current().workspace ? sources : (inactive.get(id) ?? new Map())),
      ),
    )
    if (savedAll.every(Boolean)) sessionStorage.removeItem(sessionKey)
  } catch {
    storageError()
  }
  useRuntime.subscribe((s, old) => {
    if (!switching && s.sources !== old.sources) void persistSources(current().workspace, s.sources)
  })
}

// 先在独立结果上检查所有分支，再一次替换各路来源，避免跨输入批量删除只完成一部分。
export function manageRows(
  action: { remove: Set<Row> } | { id: string; text: string } | null,
  layout?: { target: string; preview: PreviewLayout[] },
): string {
  const state = get()
  if (state.running || [...state.sources.values()].some((s) => s.busy)) return '请等待当前运行或导入完成'
  const graph = current()
  const sources = new Map(state.sources)
  let convert = ''
  let count = 0
  try {
    if (action && 'remove' in action) {
      const remove = new Set([...action.remove].map(inputRow))
      for (const [id, source] of state.sources) {
        if (!source.rows?.some((r) => remove.has(r))) continue
        const loaded = loadedText.get(source)
        if (!loaded) return '来源未就绪，请重新导入'
        const { next, metadata } = changeRows(source, loaded, remove)
        count += source.rows.length - next.rows!.length
        loadedText.set(next, { ...loaded, ...metadata })
        sources.set(id, next)
      }
      if (!count || count !== remove.size) return '预览已变化，请重新选择节点'
    } else if (action) {
      const { id, text } = action
      const input = graph.nodes.find((n) => n.id === id && n.data.kind === 'input')
      if (!input) return '请选择节点输入'
      const rows = parseSource(text).map(project)
      count = rows.length
      const source = sources.get(id)
      if (source?.rows) {
        const loaded = loadedText.get(source)
        if (!loaded) return '来源未就绪，请重新导入'
        const { next, metadata } = changeRows(source, loaded, new Set(), rows)
        loadedText.set(next, { ...loaded, ...metadata })
        sources.set(id, next)
      } else {
        if (source?.raw.trim()) return '请先导入或清空该输入中待处理的内容'
        if (input.data.option !== '节点文本') convert = id
        const raw = copyRows(rows)
        sources.set(id, parsedSource('节点文本', raw, raw))
      }
    }
    const nodes = graph.nodes.map((n) => {
      if (n.id === layout?.target) return { ...n, data: { ...n.data, preview: layout.preview } }
      if (n.id === convert) return { ...n, data: { ...n.data, option: '节点文本' } }
      return n
    })
    const nextCache = new Map(cache)
    const results = simulate({ nodes, edges: graph.edges }, sources, nextCache)
    for (const [id, result] of results) {
      const previous = state.results.get(id)
      if (!previous || previous === result || previous.issue) continue
      if (
        result.issue &&
        result.issue !== '结果为空，已停止导出' &&
        !(convert && previous.sample && ['请勿混合示例与真实来源', '上游未就绪'].includes(result.issue))
      )
        return result.issue
      // 同名节点重新编号后，旧规则可能仍合法却指向另一条连接。
      if (result.rules.length && !previous.sample && !result.issue) {
        const targets = new Set(result.rules.map((r) => r.target))
        const names = nodeNames(previous.after, previous.groups, true)
        const updated = new Map(
          nodeNames(result.after, result.groups, true).map((name, i) => [name, result.after[i]]),
        )
        if (names.some((name, i) => targets.has(name) && updated.get(name) !== previous.after[i]))
          return '操作会改变规则指向的节点，请先调整规则目标'
      }
    }
    if (convert) graph.edit(convert, { option: '节点文本' })
    if (layout) graph.edit(layout.target, { preview: layout.preview })
    cache = nextCache
    set({ sources, results })
    current().show(
      action
        ? ('remove' in action ? '已删除 ' : '已添加 ') + count + ' 个源节点 · 已按工作流重算'
        : '已更新预览和导出配置',
    )
    return ''
  } catch (e) {
    return e instanceof Invalid ? e.message : '节点操作失败，请检查内容和来源'
  }
}

export function editPreviewRow(row: Row, patch: RowEdit): string {
  const state = get()
  if (state.running || [...state.sources.values()].some((s) => s.busy)) return '请等待当前运行或导入完成'
  const owner = [...state.sources].find(([, source]) => source.rows?.includes(row))
  if (!owner) return '示例数据或旧预览不可编辑，请重新选择实际节点'
  const [id, source] = owner
  const index = source.rows!.indexOf(row)
  const metadata = loadedText.get(source)
  if (!metadata) return '来源未就绪，请重新导入'
  try {
    const replacement = modifyRow(row, patch)
    if (replacement.name !== row.name) {
      // Keep explicit references valid; do not silently change another node's selected members.
      const matchesName = (value: string) => value === row.name || value.startsWith(row.name + ' (')
      const hasPicked = current().nodes.some((n) =>
        groupItems(n.data).some((g) =>
          g.group.picks?.some((p) =>
            typeof p === 'string' ? matchesName(p) : p[0] === id && matchesName(p[1]),
          ),
        ),
      )
      const referenced =
        current().nodes.some((n) => n.data.rules?.some((rule) => matchesName(rule.target))) ||
        hasDialerReference(
          [...state.sources.values()].flatMap((s) => s.rows ?? []),
          row.name,
        )
      if (hasPicked || referenced)
        return '该名称已被手选成员、规则或中转引用，请先调整引用；仍可修改服务器和端口'
    }
    const rows = [...source.rows!]
    rows[index] = replacement
    const next = { ...source, rows }
    const edits = metadata.edits.filter(([i]) => i !== index)
    // 保存空字符串以区分主动清除中转和旧编辑记录中未修改的字段。
    const priorEdit = metadata.edits.find(([i]) => i === index)?.[1]
    const priorBase =
      priorEdit && !priorEdit.fields ? parseSource(metadata.text)[metadata.kept?.[index] ?? index] : undefined
    const fields = new Set(
      priorEdit?.fields ??
        (priorBase ? editFields.filter((field) => (row[field] ?? '') !== (priorBase[field] ?? '')) : []),
    )
    for (const field of editFields) if (replacement[field] !== row[field]) fields.add(field)
    edits.push([
      index,
      {
        name: replacement.name,
        server: replacement.server,
        port: replacement.port,
        dialer: replacement.dialer ?? '',
        fields: [...fields],
      },
    ])
    if (replacement.dialer !== row.dialer) {
      const trial = simulate(current(), new Map(state.sources).set(id, next))
      let checked = false
      for (const n of current().nodes) {
        if (n.data.kind !== 'output' || !state.results.get(n.id)?.after.includes(row)) continue
        const result = trial.get(n.id)!
        if (result.issue) return result.issue
        checked ||= result.after.includes(replacement)
      }
      if (!checked && replacement.dialer) {
        const relevant = [...trial.values()].filter((r) => r.after.includes(replacement))
        const context =
          relevant.find((r) => r.groups.some((g) => (g.origin ?? g.name) === replacement.dialer)) ??
          relevant.find((r) => r.after.some((other) => other.name === replacement.dialer)) ??
          trial.get(id)!
        checkDialers(context)
      }
    }
    loadedText.set(next, { ...metadata, edits })
    put(id, next)
    current().show('已更新预览节点及导出配置')
    return ''
  } catch (e) {
    return e instanceof Error ? e.message : '无法编辑该节点'
  }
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
// 手动和定时刷新共用同一套解析及中转匹配逻辑。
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
  const saved = old && !file && mode === '订阅链接' && raw === old.raw ? loadedText.get(old) : undefined
  const task = { ...(saved ? old : {}), mode, raw, busy: true }
  if (saved) loadedText.set(task, saved)
  put(id, task)
  try {
    const text = await readInput(mode, task.raw, file)
    if (get().sources.get(id) !== task) return
    let source = parsedSource(
      mode,
      file ? text : task.raw,
      text,
      saved?.workflow ?? current().nodes.some((n) => groupItems(n.data).some((item) => item.group.origin)),
    )
    if (old && saved) {
      const merged = refreshRows(old, saved, source, text)
      source = merged.source
      loadedText.set(source, { ...saved, ...merged.changes, text })
      const sources = new Map(get().sources)
      const baseline = simulate(current(), sources.set(id, old))
      followRelays(sources, id, merged.renames)
      const results = simulate(current(), sources.set(id, source))
      for (const [key, result] of results) {
        if (!baseline.get(key)?.issue && result.issue) throw new Invalid(result.issue)
      }
      source.refreshInfo = merged.summary
      set({ sources })
      calculate(undefined, true)
      current().show(merged.summary)
      return
    }
    put(id, source)
    if (get().paused) calculate(id)
    current().show('已导入 ' + source.rows!.length + ' 条节点记录')
  } catch (e) {
    if (get().sources.get(id) !== task) return
    const error = e instanceof Invalid ? e.message : '导入失败，请检查来源或本机服务'
    if (old && saved) {
      const fallback = { ...old, refreshInfo: '刷新失败，保留上次结果 · ' + error }
      loadedText.set(fallback, saved)
      put(id, fallback)
      if (get().paused) calculate(id)
      return current().show(fallback.refreshInfo)
    }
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
    const live = resolveLive(current(), library())
    if (live !== current()) useEditor.setState({ nodes: live.nodes })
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
  } catch (e) {
    current().show(e instanceof Error ? e.message : '运行失败')
  } finally {
    set({ running: false })
  }
}
export function outputName(format: string) {
  return format === 'Sing-box' ? 'fluxforge-sing-box.json' : 'fluxforge-mihomo.yaml'
}
export function download(id: string) {
  const node = current().nodes.find((n) => n.id === id && n.data.kind === 'output')
  const result = get().results.get(id)
  if (!node || !result || result.issue) return current().show(result?.issue || '请先完成工作流运行')
  if (result.sample) return current().show('请点击节点输入，导入真实节点后下载')
  const sing = node.data.option === 'Sing-box'
  const file = exportFile(result, node.data.option)
  const url = URL.createObjectURL(new Blob([file], { type: sing ? 'application/json' : 'application/yaml' }))
  const a = document.createElement('a')
  a.href = url
  a.download = outputName(node.data.option)
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
  current().show(
    result.dnsNotes?.length
      ? result.dnsNotes.join('；')
      : '已生成 ' + result.after.length + ' 条配置，请妥善保管文件',
  )
}
