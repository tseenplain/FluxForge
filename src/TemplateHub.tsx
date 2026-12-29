import { useEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, Download, FileCode2, Layers, Plus, Upload, X } from 'lucide-react'
import { current, update, useEditor, projectList, projectDraft } from './editor'
import { readInput, startTemplate, useRuntime } from './runtime'
import { nodeNames } from './groups'
import {
  differences,
  flowRef,
  fromCanvas,
  library,
  overlay,
  parseDocumentText,
  saveVersion,
  sourceCode,
  templateDraft,
  writeLibrary,
  type Template,
  type Revision,
} from './templates'
import { selectionDraft } from './subflows'
import { RuleShelf } from './RuleShelf'
import { addRules } from './ruleLibrary'
import type { Rule } from './rules'
import { formats } from './codec'

const tabs = ['快捷模式', '模板库', '规则库']
function message(e: unknown) {
  return e instanceof Error ? e.message : '操作失败'
}
function decode(raw: string) {
  try {
    return { draft: templateDraft(raw), error: '' }
  } catch (e) {
    return { draft: undefined, error: message(e) }
  }
}
export function TemplateHub({ close }: { close: () => void }) {
  const graph = useEditor()
  const { results } = useRuntime()
  const dialog = useRef<HTMLDialogElement>(null)
  const abort = useRef(new AbortController())
  const [tab, show] = useState(0)
  const [items, setItems] = useState(library)
  const [id, setId] = useState(items[0].id)
  const [version, setVersion] = useState(1)
  const item = items.find((t) => t.id === id) ?? items[0]
  const rev = item.versions[version - 1] ?? item.versions[0]
  const [code, setCode] = useState(() => sourceCode(rev.raw))
  const [name, setName] = useState(graph.title)
  const [title, setTitle] = useState(item.name + '工程')
  const [values, setValues] = useState<Record<string, string>>({})
  const [format, setFormat] = useState('')
  const [query, search] = useState('')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [info, tell] = useState('')
  const [base, setBase] = useState<Revision['base']>()
  const [deleting, confirmDelete] = useState(false)
  const [ruleId, selectRule] = useState(
    graph.nodes.find((n) => n.selected && n.data.kind === 'rule')?.id ??
      graph.nodes.find((n) => n.data.kind === 'rule')?.id ??
      '',
  )
  const [dest, selectDest] = useState(
    graph.nodes.find((n) => n.selected && n.data.kind === 'output')?.id ??
      graph.nodes.find((n) => n.data.kind === 'output')?.id ??
      '',
  )
  const ruleNode = graph.nodes.find((n) => n.id === ruleId)
  const parent = results.get(graph.edges.find((e) => e.target === (ruleId || dest))?.source ?? '')
  const targets = [
    'DIRECT',
    'REJECT',
    ...(parent?.groups.map((g) => g.name) ?? []),
    ...(parent ? nodeNames(parent.after, parent.groups, true) : []),
  ]
  const { draft, error: parseError } = useMemo(() => decode(tab === 0 ? rev.raw : code), [tab, rev, code])
  const origin = items.find((t) => t.id === base?.id)
  const refs = projectList().filter(({ id }) =>
    (id === graph.workspace ? graph : projectDraft(id))?.nodes.some((n) => n.data.flow?.id === item.id),
  )
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => {
      abort.current.abort()
      el.close()
    }
  }, [])
  function select(t: Template, v = t.versions.length) {
    const chosen = t.versions[v - 1]
    setId(t.id)
    setVersion(v)
    setCode(sourceCode(chosen.raw))
    setBase(chosen.base)
    setName(t.builtIn ? graph.title : t.name)
    setTitle(t.name + '工程')
    setValues({})
    setFormat('')
    confirmDelete(false)
    fail('')
    tell('')
  }
  function attempt(fn: () => void) {
    fail('')
    tell('')
    try {
      fn()
    } catch (e) {
      fail(message(e))
    }
  }
  function commit(raw: string, existing?: string, parent?: Revision['base']) {
    const saved = saveVersion(items, name, raw, existing, parent)
    setItems(library())
    select(saved)
    search('')
    tell('已保存 ' + saved.name + ' · v' + saved.versions.length)
  }
  function useProject(selected = false) {
    const raw = selected ? JSON.stringify(selectionDraft(graph, graph.title)) : fromCanvas(graph, graph.title)
    setCode(sourceCode(raw))
    setBase(undefined)
    setName(graph.title + (selected ? ' · 选区' : ''))
    tell('已载入画布结构，点击「另存模板」保存')
  }
  function exportTemplate(yaml: boolean) {
    templateDraft(code)
    const href = URL.createObjectURL(new Blob([sourceCode(code, yaml)], { type: 'text/plain' }))
    const a = document.createElement('a')
    a.href = href
    a.download = (name || item.name) + (yaml ? '.yaml' : '.json')
    a.click()
    setTimeout(() => URL.revokeObjectURL(href), 5000)
  }
  async function load(file?: File) {
    setBusy(true)
    fail('')
    tell('')
    try {
      const raw = await readInput(file ? '节点文本' : '订阅链接', url, file, abort.current.signal)
      const data = templateDraft(raw)
      setCode(sourceCode(raw))
      setName(data.title)
      setBase(undefined)
      tell('已读取 ' + data.nodes.length + ' 个单元。检查源码后另存为个人模板。')
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(false)
    }
  }
  async function create() {
    if (!draft) return
    setBusy(true)
    fail('')
    try {
      const project = structuredClone(draft)
      project.title = title.trim()
      if (format) for (const n of project.nodes) if (n.data.kind === 'output') n.data.option = format
      await startTemplate(project, values, abort.current.signal)
      close()
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(false)
    }
  }
  function insert() {
    const flow = flowRef(item, version)
    if (!dest) throw Error('请先创建并连接格式输出')
    const edge = graph.edges.find((e) => e.target === dest)
    if (!edge) throw Error('当前输出未连接')
    update({ insert: edge.id })
    current().add('subflow', undefined, undefined, flow)
    close()
  }
  function add(rows: Rule[]) {
    const merged = addRules(ruleNode?.data.rules ?? [], rows, targets)
    if (ruleNode) current().edit(ruleId, { rules: merged })
    else {
      const edge = graph.edges.find((e) => e.target === dest)
      if (!edge) throw Error('请先连接格式输出或选择规则单元')
      update({ insert: edge.id })
      current().add('rule')
      current().edit(current().inspect!, { rules: merged })
    }
    close()
    current().show('已添加 ' + (merged.length - (ruleNode?.data.rules?.length ?? 0)) + ' 条规则')
  }
  const destination = (
    <label>
      插入到输出前
      <select aria-label="选择目标输出" value={dest} onChange={(e) => selectDest(e.target.value)}>
        {graph.nodes
          .filter((n) => n.data.kind === 'output')
          .map((n) => (
            <option value={n.id} key={n.id}>
              {n.data.name} · {n.data.option}
            </option>
          ))}
      </select>
    </label>
  )
  return (
    <dialog
      ref={dialog}
      className="workflowImport hub"
      aria-label="模板与规则"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="importHeading">
        <h2>
          <BookOpen />
          模板与规则
        </h2>
        <button className="icon" aria-label="关闭模板与规则" onClick={close}>
          <X />
        </button>
      </div>
      <fieldset disabled={busy}>
        <div className="importModes">
          {tabs.map((t, i) => (
            <button
              key={t}
              aria-pressed={i === tab}
              onClick={() => {
                show(i)
                fail('')
                tell('')
                confirmDelete(false)
              }}
            >
              {t}
            </button>
          ))}
        </div>
        {tab === 2 ? (
          <div>
            <div className="hubActions">
              <label>
                规则单元
                <select value={ruleId} onChange={(e) => selectRule(e.target.value)}>
                  {graph.nodes
                    .filter((n) => n.data.kind === 'rule')
                    .map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.data.name}
                      </option>
                    ))}
                  <option value="">新建规则单元</option>
                </select>
              </label>
              {!ruleNode && destination}
            </div>
            <RuleShelf key={ruleId + dest} targets={targets} apply={add} />
          </div>
        ) : (
          <div className="hubGrid">
            <aside>
              <input
                type="search"
                placeholder="搜索模板"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              {items
                .filter((t) => t.name.toLowerCase().includes(query.toLowerCase()))
                .map((t) => (
                  <button key={t.id} aria-pressed={t.id === item.id} onClick={() => select(t)}>
                    <Layers />
                    <span>
                      {t.name}
                      <small>
                        {t.builtIn ? '内置' : '个人'} · v{t.versions.length}
                      </small>
                    </span>
                  </button>
                ))}
              {tab === 1 && (
                <>
                  <button onClick={() => attempt(() => useProject())}>
                    <Plus />
                    取当前工程
                  </button>
                  <button onClick={() => attempt(() => useProject(true))}>
                    <Plus />
                    封装选区
                  </button>
                </>
              )}
            </aside>
            <section>
              <div className="hubActions">
                <strong>{item.name}</strong>
                <select
                  aria-label="模板版本"
                  value={version}
                  onChange={(e) => select(item, Number(e.target.value))}
                >
                  {item.versions.map((_, i) => (
                    <option key={i} value={i + 1}>
                      v{i + 1}
                      {i === item.versions.length - 1 ? ' · 最新' : ''}
                    </option>
                  ))}
                </select>
              </div>
              {tab === 0 && draft ? (
                <>
                  <div className="hubSteps">
                    {draft.nodes.map((n) => (
                      <span key={n.id}>{n.data.name}</span>
                    ))}
                  </div>
                  <label>
                    新工程名称
                    <input value={title} maxLength={36} onChange={(e) => setTitle(e.target.value)} />
                  </label>
                  <label>
                    输出格式
                    <select value={format} onChange={(e) => setFormat(e.target.value)}>
                      <option value="">沿用模板</option>
                      {formats.map((f) => (
                        <option key={f}>{f}</option>
                      ))}
                    </select>
                  </label>
                  {draft.nodes
                    .filter((n) => n.data.kind === 'input')
                    .map((n) => (
                      <label key={n.id}>
                        {n.data.name}
                        <textarea
                          placeholder="订阅 URL、节点链接或配置文本"
                          spellCheck={false}
                          value={values[n.id] ?? ''}
                          onChange={(e) => setValues({ ...values, [n.id]: e.target.value })}
                        />
                      </label>
                    ))}
                  <p>
                    填写全部输入后先试算再创建。留空可直接套用画布。新工程与原工程独立，远程 URL
                    由本机导入服务读取。
                  </p>
                  <div className="hubActions">
                    <button className="action publish" disabled={!title.trim()} onClick={create}>
                      {Object.values(values).some((v) => v.trim()) ? '生成并打开工程' : '从模板创建'}
                    </button>
                    <button className="action" onClick={() => show(1)}>
                      管理模板
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="hubActions">
                    <label>
                      模板名
                      <input value={name} onChange={(e) => setName(e.target.value)} maxLength={36} />
                    </label>
                    <button className="action" onClick={() => attempt(() => commit(code, undefined, base))}>
                      另存模板
                    </button>
                    {!item.builtIn && (
                      <button
                        className="action publish"
                        onClick={() => attempt(() => commit(code, item.id, base))}
                      >
                        发布新版
                      </button>
                    )}
                  </div>
                  <div className="hubActions">
                    <button
                      onClick={() =>
                        attempt(() => {
                          setCode(sourceCode(code, false))
                        })
                      }
                    >
                      JSON
                    </button>
                    <button
                      onClick={() =>
                        attempt(() => {
                          setCode(sourceCode(code, true))
                        })
                      }
                    >
                      YAML
                    </button>
                    <button
                      onClick={() =>
                        attempt(() => {
                          setCode(fromCanvas(graph, graph.title, rev.raw))
                          tell('已将当前画布变更合入所选版本，确认后发布')
                        })
                      }
                    >
                      合入画布修改
                    </button>
                    <button
                      onClick={() =>
                        attempt(() => {
                          setName((item.name + ' 副本').slice(0, 36))
                          setBase({ id: item.id, version })
                          setCode(sourceCode(rev.raw))
                          tell('已锁定基础版本，可编辑后另存模板')
                        })
                      }
                    >
                      派生模板
                    </button>
                  </div>
                  <textarea
                    className="templateCode"
                    aria-label="模板源码"
                    value={code}
                    spellCheck={false}
                    onChange={(e) => setCode(e.target.value)}
                  />
                  {draft && (
                    <p>
                      {draft.nodes.length} 个单元 · {draft.edges.length} 条连线 ·{' '}
                      {differences(templateDraft(rev.raw), draft).join('，') || '画布结构无变化'}
                    </p>
                  )}
                  {base && (
                    <p>
                      继承 {origin?.name ?? '已移除的基础模板'} · v{base.version}{' '}
                      {origin && origin.versions.length > base.version && (
                        <button
                          onClick={() =>
                            attempt(() => {
                              setCode(
                                JSON.stringify(
                                  overlay(
                                    parseDocumentText(origin.versions[base.version - 1].raw),
                                    parseDocumentText(code),
                                    parseDocumentText(origin.versions.at(-1)!.raw),
                                  ),
                                  null,
                                  2,
                                ),
                              )
                              setBase({ id: origin.id, version: origin.versions.length })
                              tell('已合并新版基础模板，确认差异后发布')
                            })
                          }
                        >
                          合并最新基础版本
                        </button>
                      )}
                    </p>
                  )}
                  <p>
                    保存画布参数，不带真实节点输入。源码中的自定义字段和公开规则地址会保留，请勿放入凭证。
                  </p>
                  <div className="hubActions">
                    <label className="templateFile">
                      <Upload />
                      导入文件
                      <input
                        type="file"
                        accept=".json,.yaml,.yml"
                        onChange={(e) => {
                          const f = e.target.files?.[0]
                          if (f) void load(f)
                          e.target.value = ''
                        }}
                      />
                    </label>
                    <button onClick={() => attempt(() => exportTemplate(false))}>
                      <Download />
                      导出 JSON
                    </button>
                    <button onClick={() => attempt(() => exportTemplate(true))}>
                      <Download />
                      导出 YAML
                    </button>
                  </div>
                  <div className="hubActions">
                    <input placeholder="远程模板 URL" value={url} onChange={(e) => setUrl(e.target.value)} />
                    <button disabled={!url.trim()} onClick={() => load()}>
                      <FileCode2 />
                      读取模板
                    </button>
                  </div>
                  <div className="hubActions">
                    {destination}
                    <button className="action" onClick={() => attempt(insert)}>
                      插入选定版本为子工作流
                    </button>
                  </div>
                  {refs.length > 0 && <p>引用工程 · {refs.map((r) => r.title).join('、')}</p>}
                  {!item.builtIn && (
                    <div className="hubActions">
                      {version < item.versions.length && (
                        <button onClick={() => attempt(() => commit(rev.raw, item.id, rev.base))}>
                          回滚到 v{version}
                        </button>
                      )}
                      <button
                        className="danger"
                        onClick={() =>
                          attempt(() => {
                            if (!deleting) {
                              confirmDelete(true)
                              tell('再次点击删除此模板的所有版本，已固定的副本仍可运行。')
                              return
                            }
                            if (
                              items.some(
                                (t) =>
                                  t.id !== id &&
                                  (t.versions.at(-1)?.base?.id === id ||
                                    templateDraft(t.versions.at(-1)!.raw).nodes.some(
                                      (n) => n.data.option === '跟随最新' && n.data.flow?.id === id,
                                    )),
                              )
                            )
                              throw Error('有模板正在继承或跟随此模板，请先解除引用')
                            const next = items.filter((t) => t.id !== id)
                            writeLibrary(next)
                            setItems(next)
                            select(next[0])
                          })
                        }
                      >
                        {deleting ? '确认删除模板' : '删除模板'}
                      </button>
                    </div>
                  )}
                </>
              )}
              {parseError && <p role="alert">{parseError}</p>}
            </section>
          </div>
        )}
      </fieldset>
      {busy && <p role="status">正在读取并校验…</p>}
      {info && <p role="status">{info}</p>}
      {error && <p role="alert">{error}</p>}
    </dialog>
  )
}
