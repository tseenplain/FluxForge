// 在独立的 Node 进程中运行已发布的分支。网络请求由 Go 导入服务统一处理。
import { readFileSync } from 'node:fs'
import { restore } from '../src/model.ts'
import { exportFile, restoreRows, simulate } from '../src/simulate.ts'
import { refreshRows } from '../src/refresh.ts'
import { parsedSource, loadedText, followRelays } from '../src/sourceState.ts'
import { Invalid } from '../src/codec.ts'

export function render({ snapshot, updates }) {
  const { graph, inputs, output } = snapshot
  const draft = restore(JSON.stringify(graph))
  const target = draft.nodes.find((n) => n.id === output && n.data.kind === 'output')
  if (!target) throw new Invalid('未找到格式输出')
  const sources = new Map()
  for (const input of inputs) {
    const { id, mode, text, raw = text, workflow } = input
    const source = restoreRows(parsedSource(mode, raw, text, workflow), input)
    source.importedDns = input.importedDns
    loadedText.set(source, input)
    sources.set(id, source)
  }
  for (const [id, text] of Object.entries(updates ?? {})) {
    const old = sources.get(id)
    const saved = loadedText.get(old)
    const fresh = parsedSource(old.mode, old.raw, text, saved.workflow)
    const merged = refreshRows(old, saved, fresh, text)
    loadedText.set(merged.source, { ...saved, ...merged.changes, text })
    followRelays(sources, id, merged.renames)
    sources.set(id, merged.source)
  }
  const results = simulate(draft, sources)
  const result = results.get(output)
  if (result.issue || result.sample || !result.after.length)
    throw new Invalid([...results.values()].find((r) => r.issue)?.issue || '没有有效输出')
  return {
    snapshot: { ...snapshot, inputs: inputs.map((i) => loadedText.get(sources.get(i.id))) },
    file: exportFile(result, target.data.option),
    format: target.data.option,
    name: target.data.name,
    count: result.after.length,
  }
}
if (import.meta.main) {
  try {
    process.stdout.write(JSON.stringify(render(JSON.parse(readFileSync(0, 'utf8')))))
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: e instanceof Invalid ? e.message : '工作流快照无法解析' }))
  }
}
