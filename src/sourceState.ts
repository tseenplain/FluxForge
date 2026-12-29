import { identify, nodeSource } from './workflowImport.ts'
import { Invalid, type RowEdit } from './codec.ts'
import { modifyRow, type Source, type Sources, type RowChanges } from './simulate.ts'

export type Loaded = {
  text: string
  workflow: boolean
  edits: [number, RowEdit][]
  importedDns?: Source['importedDns']
} & Partial<RowChanges>
export const loadedText = new WeakMap<Source, Loaded>()
export function parsedSource(
  mode: string,
  raw: string,
  text: string,
  workflow = false,
  keepDns = false,
): Source {
  let source: Source
  if (workflow) {
    const plan = identify(text, mode, raw, false, keepDns)
    if (!plan.source || plan.skipped) throw new Invalid(plan.skipped || '请导入节点配置')
    source = plan.source
  } else source = nodeSource(text, mode, raw)
  loadedText.set(source, { text, workflow, edits: [], importedDns: source.importedDns })
  return source
}
// 另一输入的手动中转可指向本次刷新的节点。只跟随原来唯一且已确认匹配的目标。
export function followRelays(sources: Sources, id: string, renames: Map<string, string>) {
  for (const [key, source] of sources) {
    if (key === id) continue
    for (const row of source.rows ?? []) renames.delete(row.name)
  }
  for (const [key, source] of sources) {
    const loaded = loadedText.get(source)
    if (key === id || !loaded || !source.rows || source.busy) continue
    const edits = new Map(loaded.edits)
    const rows = [...source.rows]
    let changed = false
    rows.forEach((row, i) => {
      if (!row.dialer || row.dialer === 'DIRECT') return
      const dialer = renames.get(row.dialer)
      if (!dialer || dialer === row.dialer) return
      const patch = edits.get(i)
      if (!patch?.fields?.includes('dialer')) return
      const updated = { ...patch, dialer }
      rows[i] = modifyRow(row, updated)
      edits.set(i, updated)
      changed = true
    })
    if (changed) {
      const next = { ...source, rows }
      loadedText.set(next, { ...loaded, edits: [...edits] })
      sources.set(key, next)
    }
  }
}
