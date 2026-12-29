import { findGroupRow, stepName } from './groupLayout'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeftRight,
  Braces,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Network,
  Download,
  FileCode2,
  GripVertical,
  Maximize2,
  LayoutGrid,
  Minimize2,
  Pencil,
  Plus,
  Search,
  Server,
  Table2,
  Terminal,
  Trash2,
} from 'lucide-react'
import { IconButton, PreviewContext } from './parts'
import { current, update, focusGroup, useEditor } from './editor'
import { canEditRow, copyRows, exportFile, inputRow, type Row } from './simulate'
import { upstreamInputs } from './model'
import { download, editPreviewRow, manageRows, outputName } from './runtime'
import { memberNames, nodeNames, previewKeys } from './groups'
import { ProxyView, proxyListing, Relay } from './ProxyView'
import { NodeDialog, type NodeAction } from './PreviewNodes'
import { RulePreview } from './RuleEditor'
import { Relations } from './Relations'
import { DnsPreview } from './DnsPreview'
import './processing.css'

const flags: Record<string, React.ReactNode> = {
  hk: (
    <>
      <path fill="#ef3437" d="M0 0h30v20H0z" />
      {[0, 72, 144, 216, 288].map((a) => (
        <path
          key={a}
          transform={'rotate(' + a + ' 15 10)'}
          fill="white"
          d="M15 10Q10 6 16 3C13 6 18 6 15 10"
        />
      ))}
    </>
  ),
  jp: <circle cx="15" cy="10" r="6" fill="#dc183c" />,
  sg: (
    <>
      <path fill="#ef3340" d="M0 0h30v10H0z" />
      <circle fill="white" cx="7" cy="5" r="4" />
      <circle fill="#ef3340" cx="9" cy="5" r="3.6" />
      <path stroke="white" d="M8 4h1m1 2h1M9 3h1M7 6h1" />
    </>
  ),
  us: (
    <>
      <path stroke="#d73849" strokeWidth="1.55" d="M0 1h30M0 4h30M0 7h30M0 10h30M0 13h30M0 16h30M0 19h30" />
      <path fill="#335298" d="M0 0h13v11H0z" />
      <path stroke="white" strokeDasharray="1 2" d="M2 2h9M2 5h9M2 8h9" />
    </>
  ),
  de: (
    <>
      <path d="M0 0h30v7H0z" />
      <path fill="#e63438" d="M0 7h30v7H0z" />
      <path fill="#ffca18" d="M0 14h30v6H0z" />
    </>
  ),
  fr: (
    <>
      <path fill="#1654be" d="M0 0h10v20H0z" />
      <path fill="#ef3547" d="M20 0h10v20H20z" />
    </>
  ),
}
function Table({
  rows,
  groups,
  edit,
  checkbox,
  drag,
}: {
  rows: Row[]
  groups?: import('./groups').Group[]
  edit?: (row: Row) => void
  checkbox?: (row: Row) => React.ReactNode
  drag?: (row: Row, i: number) => React.HTMLAttributes<HTMLElement>
}) {
  return (
    <table>
      <thead>
        <tr>
          {['#', '节点名称', '协议', '服务器地址', '端口', '地区', ...(edit ? ['操作'] : [])].map((t) => (
            <th key={t}>{t}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i} {...drag?.(r, i)}>
            <td>
              {drag && <GripVertical className="rowGrip" aria-label="拖动排序" />}
              {checkbox?.(r)}
              {i + 1}
            </td>
            <td>
              <span className="rowName">
                {flags[r.flag] && (
                  <svg className="flag" viewBox="0 0 30 20">
                    {flags[r.flag]}
                  </svg>
                )}
                {r.name}
                <Relay row={r} groups={groups} />
              </span>
            </td>
            <td>
              <span className={'badge ' + r.protocol}>{r.protocol}</span>
            </td>
            <td>{r.server || '—'}</td>
            <td>{r.port || '—'}</td>
            <td>{r.region}</td>
            {edit && (
              <td>
                {canEditRow(r) && (
                  <IconButton tip={'编辑节点 ' + r.name} onClick={() => edit(r)}>
                    <Pencil size={14} />
                  </IconButton>
                )}
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  )
}
function RowEditor({ row, close }: { row: Row; close: () => void }) {
  const { results } = useContext(PreviewContext)
  const [dialer, setDialer] = useState(row.dialer ?? '')
  const targets = new Map([['DIRECT', 'DIRECT · 直连']])
  for (const result of results.values()) {
    if (!result.after.includes(row)) continue
    for (const other of result.after) {
      if (other !== row && other.name !== 'DIRECT') targets.set(other.name, '节点 · ' + other.name)
    }
    for (const g of result.groups) targets.set(g.origin ?? g.name, '代理组 · ' + g.name)
  }
  if (row.dialer && !targets.has(row.dialer)) targets.set(row.dialer, '当前引用 · ' + row.dialer)
  const dialog = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState(row.name)
  const [server, setServer] = useState(row.server)
  const [port, setPort] = useState(String(row.port))
  const [error, setError] = useState('')
  const direct = row.protocol === '直连'
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      className="workflowImport previewEditor"
      ref={dialog}
      aria-labelledby="preview-edit-title"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const problem = editPreviewRow(row, { name, server, port: Number(port), dialer })
          if (problem) setError(problem)
          else close()
        }}
      >
        <h2 id="preview-edit-title">编辑预览节点</h2>
        <label>
          节点名称
          <input autoFocus maxLength={128} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          协议
          <input readOnly value={row.protocol} />
        </label>
        {!direct && (
          <>
            <label>
              服务器地址
              <input maxLength={255} value={server} onChange={(e) => setServer(e.target.value)} />
            </label>
            <label>
              端口
              <input
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(e.target.value)}
              />
            </label>
            <label>
              中转目标（dialer-proxy / detour）
              <select
                value={dialer}
                onChange={(e) => {
                  setDialer(e.target.value)
                  setError('')
                }}
              >
                <option value="">不使用中转</option>
                {[...targets].map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        <p>修改将应用到原输入和下游输出。订阅刷新时保留已匹配节点的手动修改，凭证随来源更新。</p>
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" className="action" onClick={close}>
            取消
          </button>
          <button type="submit" className="action publish">
            应用修改
          </button>
        </footer>
      </form>
    </dialog>
  )
}
function FilePreview({ currentId }: { currentId?: string }) {
  const { nodes, edges } = useEditor()
  const { results } = useContext(PreviewContext)
  const outputs = nodes.filter((n) => n.data.kind === 'output')
  const reachable = new Set([currentId])
  for (const id of reachable) {
    for (const edge of edges) if (edge.source === id) reachable.add(edge.target)
  }
  const [selected, setSelected] = useState('')
  const output =
    outputs.find((n) => n.id === selected) ?? outputs.find((n) => reachable.has(n.id)) ?? outputs[0]
  const result = output && results.get(output.id)
  const format = output?.data.option
  const file = useMemo(() => {
    if (!result || result.issue || result.sample) return ''
    return exportFile(result, format)
  }, [result, format])
  if (!output || !result) return <p>请先添加格式输出单元。</p>
  return (
    <div className="filePreview">
      <div className="fileTools">
        {outputs.length > 1 && (
          <select aria-label="选择输出文件" value={output.id} onChange={(e) => setSelected(e.target.value)}>
            {outputs.map((n, i) => (
              <option key={n.id} value={n.id}>
                {i + 1} · {n.data.name} · {n.data.option}
              </option>
            ))}
          </select>
        )}
        <strong>{outputName(format)}</strong>
        {file && <span>含连接凭证，请勿公开分享</span>}
        <button disabled={!file} onClick={() => download(output.id)}>
          <Download />
          下载文件
        </button>
      </div>
      {result.dnsNotes?.map((note) => (
        <p className="dnsNotice" key={note}>
          {note}
        </p>
      ))}
      {file ? (
        <pre tabIndex={0} onKeyDown={(e) => e.stopPropagation()}>
          {file}
        </pre>
      ) : (
        <p>{result.issue || '示例节点没有真实连接配置，请先导入节点。'}</p>
      )}
    </div>
  )
}

const tabs = ['节点预览', 'DNS 预览', '输出文件', '输入对比', '原始数据', '运行日志', '关系预览'] as const
const icons = [LayoutGrid, Server, FileCode2, ArrowLeftRight, Braces, Terminal, Network]
export function Preview() {
  const { nodes, edges, inspect, groupFocus, show } = useEditor()
  const { results, running } = useContext(PreviewContext)
  const [tab, setTab] = useState<(typeof tabs)[number]>('节点预览'),
    [q, setQ] = useState('')
  const [full, setFull] = useState(false),
    [hidden, setHidden] = useState(false)
  const [height, setHeight] = useState(0)
  const [view, setView] = useState<'cards' | 'table'>()
  const node =
    nodes.find((n) => n.id === inspect) ??
    nodes.find((n) => n.selected) ??
    nodes.find((n) => n.data.kind === 'output') ??
    nodes.at(-1)
  const res = node && results.get(node.id)
  const routing = node?.data.kind === 'rule'
  useEffect(() => {
    if (routing || node?.data.kind === 'dns') {
      setTab(routing ? '节点预览' : 'DNS 预览')
      setHidden(false)
      setQ('')
    }
  }, [routing, node?.id, node?.data.kind])
  const focus = groupFocus?.id === inspect ? groupFocus : undefined
  const [choices, setChoices] = useState(new Map<string, string>())
  const [editingRow, setEditingRow] = useState<Row>()
  // 主动定位到列表行时恢复卡片，普通节点切换仍沿用用户选择的视图。
  useEffect(() => {
    if (!focus) return
    setQ('')
    setTab('节点预览')
    setHidden(false)
    setFull(false)
    setView(undefined)
  }, [focus])
  const cards =
    tab === '节点预览' &&
    !routing &&
    (view ? view === 'cards' : node?.data.kind === 'output' || node?.data.kind === 'group')
  const matches = (r: Row) => Object.values(r).join(' ').toLowerCase().includes(q.trim().toLowerCase())
  const rows = res?.after.filter(matches) ?? []
  const listing = cards && res ? proxyListing(res.after, res.groups, !!res.rules.length, q) : undefined
  const managing =
    !hidden &&
    tab === '节点预览' &&
    !routing &&
    !running &&
    node &&
    upstreamInputs({ nodes, edges }, node.id).length > 0
  const available = new Set<Row | string>((listing?.matches ?? rows).filter(canEditRow))
  for (const section of listing?.visible ?? []) {
    for (const name of section.hits) {
      if (!listing!.byName.has(name)) available.add(JSON.stringify([section.label, name]))
    }
  }
  const [selected, setSelected] = useState(new Set<Row | string>())
  const dragging = useRef<{ group: string; key: string } | null>(null)
  const names = listing?.names ?? (res ? nodeNames(res.after, res.groups, !!res.rules.length) : [])
  function drag(group: string, key: string): React.HTMLAttributes<HTMLElement> {
    return {
      draggable: true,
      onDragStart(e) {
        dragging.current = { group, key }
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('application/x-fluxforge-member', key)
      },
      onDragOver(e) {
        if (dragging.current?.group !== group) return
        e.preventDefault()
        e.currentTarget.classList.add('dropRow')
      },
      onDragLeave(e) {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) e.currentTarget.classList.remove('dropRow')
      },
      onDragEnd() {
        dragging.current = null
      },
      onDrop(e) {
        e.preventDefault()
        e.currentTarget.classList.remove('dropRow')
        const from = dragging.current
        dragging.current = null
        if (!node || !res || !from || from.group !== group || from.key === key) return
        const g = res.groups.find((item) => item.name === group)
        const list = g ? memberNames(g, names) : [...names]
        const a = list.indexOf(from.key),
          b = list.indexOf(key)
        if (a < 0 || b < 0) return
        list.splice(b, 0, ...list.splice(a, 1))
        const keys = previewKeys(res.after, res.sourceIds)
        const byName = new Map(names.map((name, i) => [name, keys[i]]))
        const order = list.map((name) => byName.get(name) ?? '@' + name)
        const layout = new Map(node.data.preview?.map((item) => [item.group, item]))
        layout.set(group, { ...layout.get(group), group, order })
        const issue = manageRows(null, { target: node.id, preview: [...layout.values()] })
        if (issue) show(issue)
      },
    }
  }
  const [action, setAction] = useState<NodeAction>()
  useEffect(() => {
    setSelected(new Set())
    setAction(undefined)
  }, [res, node?.id, q, tab, hidden])
  const chosen = new Set([...available].filter((row) => selected.has(row)))
  const all = !!available.size && chosen.size === available.size
  const chosenRows = [...chosen].filter((r): r is Row => typeof r !== 'string')
  const members = [...chosen]
    .filter((r): r is string => typeof r === 'string')
    .map((r): [string, string] => JSON.parse(r))
  function checkbox(row: Row | string, name = typeof row === 'string' ? row : row.name) {
    if (typeof row !== 'string' && !canEditRow(row)) return null
    return (
      <input
        className="rowCheck"
        type="checkbox"
        aria-label={'选择节点 ' + name}
        checked={chosen.has(row)}
        onChange={() => {
          const next = new Set(chosen)
          if (!next.delete(row)) next.add(row)
          setSelected(next)
        }}
      />
    )
  }
  async function copy() {
    if (!chosen.size) return
    let text: string
    try {
      text = chosenRows.length ? copyRows(chosenRows) : '{}'
      if (!chosenRows.length && members.length === 1 && ['DIRECT', 'REJECT'].includes(members[0][1]))
        text = members[0][1]
      else if (members.length)
        text = JSON.stringify({
          ...JSON.parse(text),
          fluxforgeMembers: [...new Set(members.map(([, name]) => name))],
        })
    } catch (e) {
      return show(e instanceof Error ? e.message : '复制失败')
    }
    try {
      await navigator.clipboard.writeText(text)
      show('已复制 ' + chosen.size + ' 个成员' + (chosenRows.length ? '，含连接凭证' : ''))
    } catch {
      setAction({ mode: 'copy', text })
    }
  }
  async function paste() {
    let text = ''
    try {
      text = await navigator.clipboard.readText()
    } catch {
      // 浏览器未授权读取时，可在弹窗内直接粘贴。
    }
    setAction({ mode: 'paste', text })
  }
  function remove() {
    if (chosen.size) setAction({ mode: 'remove', rows: new Set(chosenRows), members })
  }
  function applyUnit(kind: 'rename' | 'chain') {
    if (!node) return
    const edge = edges.find((e) => e.target === node.id)
    if (!edge || !res) return
    const keys = previewKeys(res.after, res.sourceIds)
    const selected = keys.filter((_, i) => chosen.has(res.after[i]))
    setFull(false)
    update({ insert: edge.id })
    current().add(kind, undefined, { selected })
  }
  return (
    <section
      tabIndex={-1}
      onKeyDown={(e) => {
        if (
          !managing ||
          (e.target as HTMLElement).closest('dialog, input:not([type=checkbox]), textarea, select')
        )
          return
        const key = e.key.toLowerCase()
        const ctrl = e.ctrlKey || e.metaKey
        if (ctrl && key === 'v') void paste()
        else if (ctrl && key === 'a') setSelected(available)
        else if (ctrl && key === 'c') {
          e.stopPropagation()
          if (!chosen.size) return
          void copy()
        } else if (key === 'delete' || key === 'backspace') remove()
        else if (key === 'escape' && chosen.size) setSelected(new Set())
        else return
        e.stopPropagation()
        e.preventDefault()
      }}
      onPaste={(e) => {
        if (!managing || (e.target as HTMLElement).closest('dialog, input:not([type=checkbox]), textarea'))
          return
        e.preventDefault()
        setAction({ mode: 'paste', text: e.clipboardData.getData('text/plain') })
      }}
      className={'preview' + (full ? ' full' : '') + (hidden ? ' hidden' : '')}
      style={height && !full && !hidden ? { height } : undefined}
    >
      {!full && !hidden && (
        <div
          className="resize"
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              setHeight(Math.max(140, Math.min(window.innerHeight * 0.65, window.innerHeight - e.clientY)))
          }}
        />
      )}
      <div className="tabs">
        {tabs.map((t, i) => {
          const Icon = icons[i]
          return (
            <button
              className={tab === t ? 'chosen' : ''}
              key={t}
              onClick={() => {
                setTab(t)
                setHidden(false)
              }}
            >
              <Icon />
              {routing && i === 0 ? '规则预览' : t}
              {i === 0 && <small>{routing ? (res?.rules.length ?? 0) : (res?.after.length ?? 0)}</small>}
            </button>
          )
        })}
        <span className="flex" />
        <span className="example">{res?.sample ? '示例数据' : '本地处理'}</span>
        {!hidden && tab === '节点预览' && !routing && (
          <div className="viewSwitch">
            <IconButton tip="代理视图" active={cards} onClick={() => setView('cards')}>
              <LayoutGrid />
            </IconButton>
            <IconButton tip="表格视图" active={!cards} onClick={() => setView('table')}>
              <Table2 />
            </IconButton>
          </div>
        )}
        {!hidden && (tab === '节点预览' || tab === '输入对比') && !(routing && tab === '节点预览') && (
          <label className="search">
            <Search />
            <input
              type="search"
              placeholder={cards ? '搜索代理组或节点' : '搜索节点...'}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
        )}
        <IconButton
          tip={full ? '退出全屏' : '全屏预览'}
          onClick={() => {
            setFull(!full)
            setHidden(false)
          }}
        >
          {full ? <Minimize2 /> : <Maximize2 />}
        </IconButton>
        <IconButton
          tip={hidden ? '展开预览' : '收起预览'}
          onClick={() => {
            setFull(false)
            setHidden(!hidden)
          }}
        >
          {hidden ? <ChevronUp /> : <ChevronDown />}
        </IconButton>
      </div>
      {managing && (
        <div className="nodeTools" role="toolbar" aria-label="批量管理节点">
          {res?.sample && <span className="sampleHint">示例节点只读，添加或粘贴后可批量管理</span>}
          {available.size > 0 && (
            <>
              <label title="选择所有匹配的节点，包括折叠组中的节点">
                <input
                  type="checkbox"
                  checked={all}
                  aria-label="全选节点"
                  ref={(el) => {
                    if (el) el.indeterminate = !!chosen.size && !all
                  }}
                  onChange={() => setSelected(all ? new Set() : available)}
                />
                {q ? '全选匹配' : '全选'}
              </label>
              <span>
                已选 {chosen.size} / {available.size}
              </span>
              {!!chosenRows.length && node.data.kind === 'output' && (
                <>
                  <button onClick={() => applyUnit('rename')}>批量重命名</button>
                  <button onClick={() => applyUnit('chain')}>链式代理</button>
                </>
              )}
              <button disabled={!chosen.size} onClick={copy} title="复制完整节点配置（含凭证） · Ctrl+C">
                <Copy />
                复制
              </button>
              <button
                className="danger"
                disabled={!chosen.size}
                onClick={remove}
                title="删除所选节点或组内引用 · Delete"
              >
                <Trash2 />
                删除
              </button>
            </>
          )}
          <span className="flex" />
          <button onClick={paste} title="粘贴节点 · Ctrl+V">
            <ClipboardPaste />
            粘贴
          </button>
          <button className="addNode" onClick={() => setAction({ mode: 'add' })}>
            <Plus />
            添加节点
          </button>
        </div>
      )}
      {!hidden && (
        <div className={'results' + (cards ? ' proxyResults' : '')} key={tab + '-' + node?.id}>
          {running ? (
            <p>正在运行…</p>
          ) : tab === 'DNS 预览' ? (
            <DnsPreview currentId={node?.id} />
          ) : tab === '输出文件' ? (
            <FilePreview currentId={node?.id} />
          ) : tab === '运行日志' ? (
            <div className="log">
              {nodes.map((n) => {
                const r = results.get(n.id)!
                return (
                  <div key={n.id}>
                    {stepName(n.data)} ·{' '}
                    {r.issue || (r.sample ? '示例' : '本地') + '计算完成，输出 ' + r.after.length + ' 条'}
                  </div>
                )
              })}
            </div>
          ) : !res || res.issue ? (
            <p>{res?.issue || '请添加单元'}</p>
          ) : tab === '关系预览' ? (
            <Relations result={res} />
          ) : tab === '原始数据' ? (
            <pre>{JSON.stringify(routing ? res.rules : res.after, null, 2)}</pre>
          ) : tab === '输入对比' ? (
            <div className="compare">
              <article>
                输入 · {res.before.length}
                <Table rows={res.before.filter(matches)} />
              </article>
              <article>
                输出 · {res.after.length}
                <Table rows={rows} groups={res.groups} edit={setEditingRow} />
              </article>
            </div>
          ) : routing ? (
            <RulePreview rules={res.rules} />
          ) : cards ? (
            <ProxyView
              listing={listing!}
              drag={drag}
              checkbox={checkbox}
              rows={res.after}
              groups={res.groups}
              query={q}
              setQuery={setQ}
              flags={flags}
              focus={focus}
              choices={choices}
              choose={(key, value) => setChoices(new Map(choices).set(key, value))}
              editRow={(row) => setEditingRow(row)}
              editGroup={(id) => {
                const target = findGroupRow(nodes, id)
                if (target) focusGroup(target.id, target.index)
              }}
            />
          ) : rows.length ? (
            <Table
              rows={rows}
              groups={res.groups}
              edit={setEditingRow}
              checkbox={checkbox}
              drag={(row, i) => drag('', names[q.trim() ? res.after.indexOf(row) : i])}
            />
          ) : (
            <p>{q ? '没有匹配的节点' : '暂无输出'}</p>
          )}
        </div>
      )}
      {editingRow && <RowEditor row={inputRow(editingRow)} close={() => setEditingRow(undefined)} />}
      {action && node && (
        <NodeDialog
          action={action}
          target={node.id}
          close={(changed) => {
            setAction(undefined)
            if (changed) {
              setSelected(new Set())
              setQ('')
            }
          }}
        />
      )}
    </section>
  )
}
