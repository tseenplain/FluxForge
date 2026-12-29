import { groupItems, groupPatch, rowId, stepName, type GroupItem } from './groupLayout'
import './groupList.css'
import { RulePanel } from './RuleEditor'
import { SubflowPanel,ExtensionPanel } from './TemplatePanels'
import { ProcessingPanel } from './ProcessingPanel'
import { ruleLine } from './rules'
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { CSSProperties, DragEvent, MouseEvent, ReactNode } from 'react'
import { Handle, Position, BaseEdge, getBezierPath, EdgeLabelRenderer, useViewport } from '@xyflow/react'
import type { NodeProps, EdgeProps } from '@xyflow/react'
import {
  Activity,
  Link2,
  TextCursorInput,
  Server,
  ArrowDownAZ,
  Box,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  CircleCheck,
  Ellipsis,
  Filter,
  Globe,
  Network,
  Route,
  Layers,
  Merge,
  Plus,
  Search,
  Trash2,
  X,
  Clock3,
  LoaderCircle,
  TriangleAlert,
  SlidersHorizontal,
  Copy,
  Clipboard,
  Unplug,
} from 'lucide-react'
import { changeInput, decodeInputAddress, download, loadSource, single, useRuntime } from './runtime'
import { formats } from './codec'
import {
  memberNames,
  memberRefs,
  previewKeys,
  nodeNames,
  protocols,
  scopes,
  testUrl,
  type MemberRef,
  type Settings,
} from './groups'
import { countUnverified, type Results, type Row } from './simulate'
import { catalog, groupNext, groupPrevious, groupOffset, upstreamInputs, connectionError, type Kind, type Step } from './model'
import { current, update, select, useEditor, dismiss, focusGroup, inspectNode } from './editor'

export const PreviewContext = createContext<{
  results: Results
  running: boolean
}>({
  results: new Map(),
  running: false,
})
const icons = {
  input: Globe,
  dedupe: Layers,
  filter: Filter,
  chain: Link2,
  subflow: Layers,
  condition: Route,
  dns: Server,
  basic: SlidersHorizontal,
  rename: TextCursorInput,
  merge: Merge,
  sort: ArrowDownAZ,
  group: Network,
  rule: Route,
  output: Box,
}
const tint = (kind: Kind) => ({ '--accent': catalog[kind].color }) as CSSProperties
export function IconButton({
  tip,
  children,
  onClick,
  active = false,
  disabled = false,
  cls = '',
}: {
  tip: string
  children: ReactNode
  onClick: (e: MouseEvent) => void
  active?: boolean
  disabled?: boolean
  cls?: string
}) {
  return (
    <button
      type="button"
      title={tip}
      aria-label={tip}
      disabled={disabled}
      onClick={onClick}
      className={'icon ' + cls + (active ? ' active' : '')}
    >
      {children}
    </button>
  )
}
export function openMenu(e: MouseEvent | globalThis.MouseEvent, id?: string) {
  e.preventDefault()
  e.stopPropagation()
  if (id && !current().nodes.some((n) => n.id === id && n.selected)) select(id)
  update({
    menu: {
      x: Math.min(window.innerWidth - 188, e.clientX),
      y: Math.min(window.innerHeight - 236, e.clientY),
      id,
    },
  })
}
export function Card({ data, id }: NodeProps<Step>) {
  const { running, results } = useContext(PreviewContext)
  const items = groupItems(data)
  const res = results.get(id)
  const { zoom } = useViewport()
  // React Flow may still render a removed node for one reconciliation pass.
  if (!res) return null
  const compact = zoom < 0.52 || data.collapsed
  const { kind, option } = data
  const Icon = icons[kind]
  const spec = catalog[kind]
  return (
    <div className={'card ' + (kind === 'group' ? 'groupCard ' : '') + (compact ? 'compact' : '')} style={tint(kind)}>
      {kind !== 'input' && (
        <Handle
          type="target"
          position={Position.Left}
          title={['group', 'dedupe', 'merge'].includes(kind) ? '输入 · 可连接多路' : '输入'}
        />
      )}
      {kind === 'group' && <Handle id={groupPrevious} className="continuationHandle" type="target" position={Position.Top} title="承接上一个代理组列表" />}
      <div className="cardTitle">
        <span className="tile">
          <Icon size={21} />
        </span>
        <strong title={stepName(data)}>{stepName(data)}</strong>
        {kind === 'group' && !compact && <span className="listCount">{items.length}</span>}
        {compact && <small>{kind === 'group' ? items.length + ' 组' : res.after.length + ' 条'}</small>}
        <div className="nodrag actions" onClick={(e) => e.stopPropagation()}>
          <IconButton tip="节点菜单" onClick={(e) => openMenu(e, id)}>
            <Ellipsis />
          </IconButton>
          {zoom >= 0.52 && (
            <IconButton
              tip={compact ? '展开节点' : '折叠节点'}
              onClick={() => current().edit(id, { collapsed: !compact })}
            >
              {compact ? <ChevronDown /> : <ChevronUp />}
            </IconButton>
          )}
        </div>
      </div>
      {!compact && (
        <>
          {kind === 'group' ? (
            <GroupRows id={id} items={items} />
          ) : (
            <div className="config">
              <span>{spec.field}</span>
              <b>
                {kind === 'subflow' && data.flow && option!=='停用' ? data.flow.draft.title+' · v'+data.flow.version :
                kind === 'chain' && option === '设置中转'
                  ? data.processing?.targetKey
                    ? res.after[previewKeys(res.after, res.sourceIds).indexOf(data.processing.targetKey)]?.name ?? '目标缺失'
                    : data.processing?.target || '未指定'
                  : kind === 'rule' && option === '启用'
                  ? (data.rules ?? []).filter((r) => !r.disabled).length + ' 条启用'
                  : option}
              </b>
            </div>
          )}
          <div className="cardFoot">
            {running ? (
              <LoaderCircle className="spin" />
            ) : res.issue ? (
              <TriangleAlert className="warn" />
            ) : (
              <CircleCheck className="ok" />
            )}
            {running
              ? '运行中'
              : (res.issue ? (
                  <span className="shortIssue" title={res.issue}>
                    {res.issue}
                  </span>
                ) : null) || (
                  <>
                    {kind === 'group' ? (
                      items.length + ' 组 · ' + res.after.length + ' 个节点'
                    ) : (
                      <>
                        {kind === 'input'
                          ? '已读取'
                          : kind === 'output'
                            ? '已输出'
                            : res.before.length + ' →'}{' '}
                        {res.after.length} 条
                      </>
                    )}
                  </>
                )}
            {!running && !res.issue && (
              <small>
                <Clock3 />
                {res.ms < 1 ? '<1' : Math.round(res.ms)} ms
              </small>
            )}
          </div>
        </>
      )}
      {kind !== 'output' && <Handle type="source" position={Position.Right} title="输出" />}
      {kind === 'group' && <Handle id={groupNext} className="continuationHandle" type="source" position={Position.Bottom} title="承接下一个代理组列表" />}
    </div>
  )
}
export function Wire(props: EdgeProps) {
  const [path, x, y] = getBezierPath(props)
  const { running } = useContext(PreviewContext)
  return (
    <>
      <BaseEdge
        path={path}
        interactionWidth={20}
        style={{
          stroke: props.selected || running ? '#f97316' : 'var(--wire)',
          strokeWidth: 2,
          strokeDasharray: running ? '6 5' : undefined,
        }}
        className={running ? 'flowing' : ''}
      />
      {props.sourceHandleId !== groupNext && <EdgeLabelRenderer>
        <button
          className="insert nodrag nopan"
          title="插入单元"
          aria-label="插入单元"
          style={{ transform: 'translate(-50%, -50%) translate(' + x + 'px,' + y + 'px)' }}
          onClick={() => {
            dismiss()
            update({ insert: props.id, library: true })
          }}
        >
          <Plus size={14} />
        </button>
      </EdgeLabelRenderer>}
    </>
  )
}
export function Library() {
  const [query, setQuery] = useState('')
  const insert = useEditor((s) => s.insert)
  const types = (Object.keys(catalog) as Kind[]).filter(
    (k) => (!insert || !['input', 'output'].includes(k)) && catalog[k].name.includes(query),
  )
  return (
    <aside className="panel library">
      <h3>
        {insert ? '插入处理单元' : '单元库'}
        <IconButton tip="关闭单元库" onClick={dismiss}>
          <X />
        </IconButton>
      </h3>
      <label className="search">
        <Search />
        <input autoFocus placeholder="搜索单元" value={query} onChange={(e) => setQuery(e.target.value)} />
      </label>
      {types.map((k) => {
        const Icon = icons[k]
        return (
          <button
            className="entry"
            key={k}
            style={tint(k)}
            draggable={!insert}
            onDragStart={(e) => e.dataTransfer.setData('application/fluxforge', k)}
            onClick={() => current().add(k)}
          >
            <span className="tile">
              <Icon />
            </span>
            {catalog[k].name}
            <Plus />
          </button>
        )
      })}
      {!types.length && <p>未找到相关单元</p>}
      {!insert && <p>点击添加，或拖到画布中</p>}
    </aside>
  )
}

const groupDragType = 'application/fluxforge-group-row'
function GroupRows({ id, items, panel = false }: { id: string; items: GroupItem[]; panel?: boolean }) {
  const focus = useEditor((s) => (s.groupFocus?.id === id ? s.groupFocus : undefined))
  const active = focus?.index ?? -1
  const offset = useEditor((s) => groupOffset(s, id))
  const [dragOver, setDragOver] = useState(-1)
  const groups = useContext(PreviewContext).results.get(id)?.groups ?? []
  const counts = new Map(groups.map((g) => [g.id, g.members.length + g.children.length]))
  const [query, setQuery] = useState('')
  const searchable = panel && items.length > 5
  const box = useRef<HTMLDivElement>(null)
  const filter = searchable ? query.trim().toLowerCase() : ''
  const rows = items
    .map((item, i) => ({ item, i }))
    .filter(({ item }) => (item.name + ' ' + item.option).toLowerCase().includes(filter))
  // 选中行变化或改名后保持可见，输入搜索词时允许暂时隐藏当前行。
  useEffect(() => {
    if (!searchable || !rows.some(({ i }) => i === active)) setQuery('')
  }, [focus, items.length, items[active]?.name, items[active]?.option])
  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>('[aria-pressed=true]')
    if (el && box.current) {
      const rect = el.getBoundingClientRect(),
        list = box.current.getBoundingClientRect()
      if (rect.top < list.top || rect.bottom > list.bottom)
        box.current.scrollTop += ((rect.top - list.top) * box.current.offsetHeight) / list.height
    }
  }, [active, focus, items.length, query])
  const append = (e: MouseEvent) => {
    e.stopPropagation()
    setQuery('')
    current().appendGroup(id)
  }
  function allowDrop(e: DragEvent, index: number) {
    if (!e.dataTransfer.types.includes(groupDragType)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
    setDragOver(index)
  }
  function drop(e: DragEvent, index: number) {
    if (!e.dataTransfer.types.includes(groupDragType)) return
    e.preventDefault()
    e.stopPropagation()
    setDragOver(-1)
    try {
      const row = JSON.parse(e.dataTransfer.getData(groupDragType))
      if (row.workspace === current().workspace && typeof row.id === 'string' && Number.isInteger(row.index)) {
        setQuery('')
        current().moveGroup(row.id, row.index, index, id)
      }
    } catch { /* ignore other drag sources */ }
  }
  return (
    <div
      className={'groupRows nodrag nopan nowheel' + (panel ? ' panelRows' : '') + (dragOver === items.length ? ' dropEnd' : '')}
      onDragOver={(e) => allowDrop(e, items.length)}
      onDrop={(e) => drop(e, items.length)}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDragOver(-1)
      }}
    >
      {searchable && (
        <input
          aria-label="搜索代理组"
          type="search"
          placeholder="搜索组名或策略"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <div className="groupScroll" ref={box} role="group" aria-label="代理组列表">
        {rows.map(({ item, i }) => (
          <button
            key={i}
            className={'groupLine' + (dragOver === i ? ' rowDrop' : '')}
            title={item.name + ' · ' + item.option + ' · 拖动排序或移动到其他代理组列表'}
            aria-pressed={active === i}
            draggable
            onDragStart={(e) => {
              e.stopPropagation()
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData(groupDragType, JSON.stringify({ workspace: current().workspace, id, index: i }))
            }}
            onDragOver={(e) => allowDrop(e, i)}
            onDragLeave={() => setDragOver(-1)}
            onDragEnd={() => setDragOver(-1)}
            onDrop={(e) => drop(e, i)}
            onKeyDown={(e) => {
              if (e.altKey && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
                e.preventDefault()
                e.stopPropagation()
                current().moveGroup(id, i, i + (e.key === 'ArrowUp' ? -1 : 1))
              }
            }}
            onClick={(e) => {
              e.stopPropagation()
              focusGroup(id, i)
            }}
          >
            <span>{offset + i + 1}</span>
            <strong>{item.name}</strong>
            {counts.has(rowId(id, i)) && (
              <span className="memberCount" title="成员数">
                {counts.get(rowId(id, i))} 项
              </span>
            )}
            <small>{item.option}</small>
            <ChevronRight />
          </button>
        ))}
        {!rows.length && (items.length
          ? <p>没有匹配的代理组</p>
          : <p className="emptyGroupDrop">将其他代理组拖入此处</p>)}
      </div>
      <button className="listAdd" aria-label={panel ? '添加代理组' : '在列表中添加代理组'} onClick={append}>
        <Plus />
        添加代理组
      </button>
      <button className="listAppend" aria-label={panel ? '添加代理组列表' : '承接添加代理组列表'} onClick={(e) => {
        e.stopPropagation()
        current().appendGroupList(id)
      }}>
        <Plus />
        添加代理组列表
      </button>
    </div>
  )
}
function InputConnections({ node }: { node: Step }) {
  const { edges, nodes, connect, checkpoint } = useEditor()
  const { results } = useContext(PreviewContext)
  const incoming = edges.filter((e) => e.target === node.id)
  const attached = new Set(incoming.map((e) => e.source))
  const available = nodes.filter((n) =>
    (n.data.kind === 'input' || (node.data.kind === 'group' && n.data.kind === 'group')) &&
    !attached.has(n.id) && !connectionError({ nodes, edges }, n.id, node.id),
  )
  return (
    <details className="inputConnections">
      <summary>管理输入 · 已连接 {incoming.length} 路</summary>
      <p>
        {node.data.kind === 'dedupe'
          ? '按连线顺序一起去重，重复时保留第一条。'
          : '按连线顺序汇总各路节点，可在编辑成员时筛选来源。'}
      </p>
      {incoming.map((edge) => {
        const upstream = nodes.find((n) => n.id === edge.source)!
        const result = results.get(upstream.id)!
        const label = stepName(upstream.data)
        return (
          <div key={edge.id}>
            <span title={label}>{label}</span>
            <small title={result.issue || undefined}>
              {result.issue ? '未就绪' : result.after.length + ' 条'}
            </small>
            <button
              aria-label={'断开 ' + label}
              onClick={() => {
                checkpoint()
                update({ edges: edges.filter((e) => e.id !== edge.id) })
              }}
            >
              断开
            </button>
          </div>
        )
      })}
      {available.map((n) => (
        <div key={n.id}>
          <span title={stepName(n.data)}>{stepName(n.data)}</span>
          <button aria-label={'连接 ' + stepName(n.data)} onClick={() => connect(n.id, node.id)}>
            <Plus />
            连接
          </button>
        </div>
      ))}
      {!available.length && <p>可从单元库或代理组列表添加更多输入。</p>}
    </details>
  )
}

function GroupInputs({
  id,
  settings,
  change,
}: {
  id: string
  settings: Settings
  change: (ids: string[] | undefined, connectFrom?: string) => void
}) {
  const { nodes, edges } = useEditor()
  const inputs = nodes.filter((n) => n.data.kind === 'input')
  const connected = new Set(upstreamInputs({ nodes, edges }, id))
  const selected = new Set(settings.inputIds ?? connected)
  const direct = new Set(edges.filter((edge) => edge.target === id).map((edge) => edge.source))
  const total = [...connected].filter((source) => selected.has(source)).length
  return (
    <div className="groupInputs" role="group" aria-label="选择节点输入">
      <div>
        <strong>节点输入 · 已选 {total} 路</strong>
        {settings.inputIds && <button onClick={() => change(undefined)}>全部已接入</button>}
      </div>
      {inputs.map((input) => {
        const source = input.id
        const linked = connected.has(source)
        return (
          <label key={source}>
            <input
              type="checkbox"
              aria-label={input.data.name}
              checked={linked && selected.has(source)}
              onChange={(e) => {
                const next = new Set(selected)
                if (e.target.checked) next.add(source)
                else next.delete(source)
                change([...next], linked ? undefined : source)
              }}
            />
            <span title={input.data.name}>{input.data.name}</span>
            <small>{direct.has(source) ? '已直连' : linked ? '经上游' : '勾选接入'}</small>
          </label>
        )
      })}
      {!inputs.length ? (
        <p>请先在单元库添加节点输入。</p>
      ) : (
        <p>
          勾选可接入新来源。取消勾选只影响本组，保留画布连线。
          {settings.picks && '更改来源会重置本组手选成员。'}
        </p>
      )}
    </div>
  )
}

function MemberPicker({
  name,
  rows,
  sourceIds,
  inputIds,
  members,
  childrenCount,
  close,
  apply,
}: {
  name: string
  rows: Row[]
  sourceIds: string[]
  inputIds?: string[]
  members: number[]
  childrenCount: number
  close: () => void
  apply: (keys: MemberRef[]) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [checked, setChecked] = useState(() => new Set(members))
  const [query, setQuery] = useState('')
  const [onlyChecked, setOnlyChecked] = useState(false)
  const [source, setSource] = useState('')
  const nodes = useEditor((s) => s.nodes)
  const allowed = inputIds && new Set(inputIds)
  const candidates = sourceIds.flatMap((id, i) => (!allowed || allowed.has(id) ? [i] : []))
  const sources = new Map(
    [...new Set(candidates.map((i) => sourceIds[i]))].map((id) => [
      id,
      nodes.find((n) => n.id === id)?.data.name ?? '节点输入',
    ]),
  )
  const keys = nodeNames(rows, [])
  const filter = query.trim().toLowerCase()
  const visible = candidates.filter(
    (i) =>
      (!source || source === sourceIds[i]) &&
      (!onlyChecked || checked.has(i)) &&
      [keys[i], rows[i].protocol, rows[i].region].join(' ').toLowerCase().includes(filter),
  )
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  function toggle(indexes: number[], value: boolean) {
    const next = new Set(checked)
    for (const i of indexes) {
      if (value) next.add(i)
      else next.delete(i)
    }
    setChecked(next)
  }
  const empty = !checked.size && !childrenCount
  return (
    <dialog
      ref={dialog}
      className="workflowImport memberPicker"
      aria-labelledby="member-title"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="importHeading">
        <h2 id="member-title">编辑成员</h2>
        <IconButton tip="关闭成员编辑" onClick={close}>
          <X />
        </IconButton>
      </div>
      <p>
        {name} · 已选 {checked.size} / {candidates.length} 个节点
        {childrenCount > 0 && ' · 保留 ' + childrenCount + ' 个子组或策略'}
      </p>
      <input
        type="search"
        aria-label="搜索成员节点"
        placeholder="搜索节点名称、协议或地区"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {sources.size > 1 && (
        <select aria-label="筛选节点输入" value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">全部输入 · {sources.size} 路</option>
          {[...sources].map(([id, label]) => (
            <option value={id} key={id}>
              {label}
            </option>
          ))}
        </select>
      )}
      <div className="memberActions">
        <button aria-pressed={onlyChecked} onClick={() => setOnlyChecked(!onlyChecked)}>
          只看已选
        </button>
        <button disabled={!visible.length} onClick={() => toggle(visible, true)}>
          全选当前
        </button>
        <button disabled={!visible.length} onClick={() => toggle(visible, false)}>
          清除当前
        </button>
      </div>
      <div className="memberList">
        {visible.map((i) => (
          <label key={i}>
            <input
              type="checkbox"
              aria-label={keys[i]}
              checked={checked.has(i)}
              onChange={(e) => toggle([i], e.target.checked)}
            />
            <span title={keys[i]}>{keys[i]}</span>
            {sources.size > 1 && (
              <span className="memberSource" title={sources.get(sourceIds[i])}>
                {sources.get(sourceIds[i])}
              </span>
            )}
            <small>{rows[i].protocol}</small>
          </label>
        ))}
        {!visible.length && <p>没有匹配的节点</p>}
      </div>
      {empty && <p role="alert">请至少选择一个成员</p>}
      <footer>
        <button className="action" onClick={close}>
          取消
        </button>
        <button
          className="action publish"
          disabled={empty}
          onClick={() => apply(memberRefs(rows, sourceIds).filter((_, i) => checked.has(i)))}
        >
          应用选择
        </button>
      </footer>
    </dialog>
  )
}

export function Inspector({ node }: { node: Step }) {
  const incoming = useEditor((s) => s.edges.find((e) => e.target === node.id))
  const source = useRuntime((s) => s.sources.get(node.id))
  const sources = useRuntime((s) => s.sources)
  const dnsInputs = node.data.kind === 'dns'
    ? upstreamInputs(current(),node.id).flatMap(id=>sources.get(id)?.importedDns ?? [])
    : []
  const { kind } = node.data
  const items = groupItems(node.data)
  const active = useEditor((s) => Math.min(s.groupFocus?.index ?? 0, items.length - 1))
  const emptyList = kind === 'group' && !items.length
  const offset = useEditor((s) => groupOffset(s, node.id))
  const { name, option, group: settings } = items[active] ?? node.data
  const currentGroup = rowId(node.id, active)
  const [picking, setPicking] = useState(false)
  const spec = catalog[kind],
    Icon = icons[kind]
  const { results } = useContext(PreviewContext)
  const result = results.get(node.id)!
  const editable = (result.editableGroups ?? result.groups).find((g) => g.id === currentGroup)
  const unverified = countUnverified(result.after)
  const privateInput = kind === 'input' && !option.startsWith('示例')
  const edit = (patch: Partial<Step['data']>, connectFrom?: string) => {
    if (kind !== 'group') return current().edit(node.id, patch)
    const rows = groupItems(current().nodes.find((n) => n.id === node.id)!.data)
    if (!rows[active]) return
    rows[active] = { ...rows[active], ...patch, group: patch.group ?? rows[active].group }
    current().edit(node.id, groupPatch(rows), connectFrom)
  }
  const configure = (patch: Partial<Settings>) => edit({ group: { ...settings!, ...patch } })
  const names = nodeNames(result.after, result.groups, !!result.rules.length)
  const renamed = names.filter((name, i) => name !== result.after[i].name).length
  return (
    <aside className="panel inspector" style={tint(kind)}>
      <h3>
        <SlidersHorizontal /> 节点属性
        <IconButton tip="关闭属性" onClick={dismiss}>
          <X />
        </IconButton>
      </h3>
      <div className="identity">
        <span className="tile">
          <Icon />
        </span>
        {kind === 'group' ? stepName(node.data) + ' · ' + items.length : spec.name}
      </div>
      {(kind === 'group' || kind === 'dedupe') && <InputConnections node={node} />}
      {kind === 'group' && <GroupRows id={node.id} items={items} panel />}
      {kind === 'group' && !emptyList && (
        <div className="editGroupTitle">
          编辑第 {offset + active + 1} 组
          <button
            className="editMembers"
            disabled={
              !editable ||
              !result.before.length ||
              (settings?.inputIds !== undefined &&
                !result.sourceIds.some((id) => settings.inputIds!.includes(id)))
            }
            onClick={() => setPicking(true)}
          >
            编辑成员
          </button>
          {items.length > 1 && (
            <button
              onClick={() => {
                const next = items.filter((_, i) => i !== active)
                current().edit(node.id, groupPatch(next))
                focusGroup(node.id, Math.min(active, next.length - 1))
              }}
            >
              <Trash2 />
              移除此组
            </button>
          )}
        </div>
      )}
      {!emptyList && <>
      <label>
        {kind === 'group' ? '代理组名称' : '节点名称'}
        <input
          key={active + name}
          defaultValue={name}
          maxLength={kind === 'group' ? 128 : 28}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
          onBlur={(e) => {
            const v = e.target.value.trim() || name
            e.target.value = v
            if (v !== name) edit({ name: v })
          }}
        />
      </label>
      <label>
        {spec.field}
        <select value={option} onChange={(e) => edit({ option: e.target.value })}>
          {spec.options.filter(o=>o!=='沿用原配置'||dnsInputs.length||option===o).map((o) => (
            <option key={o} value={o} disabled={kind === 'output' && !formats.includes(o)}>
              {kind==='dns' && dnsInputs.length && o==='启用' ? '启用（自定义）' : o}
              {kind === 'group' && ['故障转移', '负载均衡'].includes(o) ? '（仅 Mihomo）' : ''}
              {kind === 'output' && !formats.includes(o) ? '（暂未支持）' : ''}
            </option>
          ))}
        </select>
      </label>
      </>}
      {kind === 'dns' && option==='沿用原配置' && dnsInputs.map((dns,i)=>(
        <div className="report importedDns" key={i}>
          <strong>{dns.sing?'Sing-box':'Mihomo'} · 原配置 DNS</strong>
          <p>与上游节点输入关联。选择「启用（自定义）」可替换 DNS，切回「沿用原配置」可恢复。停用后不再写入此设置。</p>
          <details>
            <summary>查看原始 DNS · {Object.keys(dns.config).length} 个字段</summary>
            <pre>{JSON.stringify(dns.config,null,2)}</pre>
          </details>
        </div>
      ))}
      {['chain','rename','filter','basic','dns','condition'].includes(kind) && option!=='沿用原配置' &&
        <ProcessingPanel node={node} parent={incoming && results.get(incoming.source)} />}
      {kind==='subflow'&&<SubflowPanel node={node}/>}
      {kind==='output'&&<ExtensionPanel key={option} node={node}/>}
      {kind === 'rule' && (
        <RulePanel
          rules={node.data.rules ?? []}
          parent={incoming && results.get(incoming.source)}
          apply={(rules) => edit({ rules })}
        />
      )}
      {settings && !emptyList && (
        <>
          <label>
            成员来源
            <select
              value={settings.scope}
              onChange={(e) =>
                configure({
                  scope: e.target.value as Settings['scope'],
                  picks: undefined,
                  inputIds: undefined,
                })
              }
            >
              {settings.origin && <option value="来源成员">来源成员</option>}
              {scopes.map((scope) => (
                <option key={scope}>{scope}</option>
              ))}
            </select>
          </label>
          {settings.scope === '节点输入' && (
            <GroupInputs
              id={node.id}
              settings={settings}
              change={(inputIds, connectFrom) =>
                edit({ group: { ...settings, inputIds, picks: undefined } }, connectFrom)
              }
            />
          )}
          {picking && editable && (
            <MemberPicker
              name={name}
              rows={result.before}
              sourceIds={result.sourceIds}
              inputIds={settings.inputIds}
              members={editable.members}
              childrenCount={editable.children.length}
              close={() => setPicking(false)}
              apply={(picks) => {
                const scope =
                  settings.scope === '来源成员'
                    ? '来源成员'
                    : editable.children.length
                      ? '上游组和节点'
                      : '节点输入'
                configure({ scope, picks })
                setPicking(false)
              }}
            />
          )}
          {settings.picks && (
            <button className="resetMembers" onClick={() => configure({ picks: undefined })}>
              恢复来源默认成员
            </button>
          )}
          {settings.scope === '名称匹配' && (
            <label>
              名称包含任一关键词
              <input
                key={settings.keywords}
                defaultValue={settings.keywords}
                placeholder="香港, HK, Hong Kong"
                maxLength={200}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
                onBlur={(e) => {
                  const keywords = e.target.value.trim()
                  if (keywords !== settings.keywords) configure({ keywords })
                }}
              />
            </label>
          )}
          {settings.scope === '指定协议' && (
            <label>
              成员协议
              <select value={settings.protocol} onChange={(e) => configure({ protocol: e.target.value })}>
                {protocols.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </label>
          )}
          {option !== '手动选择' && (
            <>
              <label>
                检测间隔（秒）
                <input
                  type="number"
                  min={1}
                  max={86400}
                  key={settings.interval}
                  defaultValue={settings.interval}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur()
                  }}
                  onBlur={(e) => {
                    const interval = e.target.valueAsNumber
                    if (!Number.isInteger(interval) || interval < 1 || interval > 86400) {
                      e.target.value = String(settings.interval)
                      current().show('检测间隔须为 1 至 86400 秒的整数')
                    } else if (interval !== settings.interval) configure({ interval })
                  }}
                />
              </label>
              <p className="probeHint">
                {result.groups.find((g) => g.id === currentGroup)?.url
                  ? '沿用原配置的检测地址。'
                  : '客户端使用 ' + testUrl + ' 检测连通性。'}
              </p>
            </>
          )}
          <p>选择「仅上游组」可引用前面的组。修改本行不会改变其他行的匹配规则。</p>
        </>
      )}
      {privateInput && (
        <div className="source">
          {option === '订阅链接' ? (
            <label>
              订阅地址
              <input
                type="url"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="HTTP / HTTPS 地址或 Base64"
                onPaste={(e) => {
                  const text = e.clipboardData.getData('text')
                  if (!/^https?:\/\//i.test(text.trim())) {
                    const address = decodeInputAddress(node.id, text, false)
                    if (address) {
                      e.preventDefault()
                      current().show('已解析 Base64 订阅地址')
                    }
                  }
                }}
                onBlur={() => {
                  if (source?.raw.trim() && !/^https?:\/\//i.test(source.raw.trim())) decodeInputAddress(node.id, source.raw, false)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && source?.raw.trim() && !source.busy) void loadSource(node.id)
                }}
                value={source?.raw ?? ''}
                onChange={(e) => changeInput(node.id, option, e.target.value)}
              />
            </label>
          ) : (
            <label>
              节点文本
              <textarea
                autoComplete="off"
                spellCheck={false}
                rows={4}
                placeholder="每行一条链接，或粘贴 Base64、YAML、JSON"
                value={source?.raw ?? ''}
                onChange={(e) => changeInput(node.id, option, e.target.value)}
              />
            </label>
          )}
          <div className="sourceActions">
            {option === '订阅链接' && <button disabled={!source?.raw.trim() || source.busy} onClick={() => {
              const value = decodeInputAddress(node.id, source?.raw ?? '')
              if (value && value === source?.raw.trim()) current().show('当前订阅地址有效')
            }}>Base64 解析</button>}
            <button
              className="action publish"
              disabled={!source?.raw.trim() || source.busy}
              onClick={() => loadSource(node.id)}
            >
              {source?.busy ? '读取中' : option === '订阅链接' && source?.rows ? '强制刷新' : '导入'}
            </button>
            {option === '节点文本' && (
              <label className="action file">
                选择文件
                <input
                  type="file"
                  accept=".txt,.json,.yaml,.yml"
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    if (file) loadSource(node.id, file)
                    e.target.value = ''
                  }}
                />
              </label>
            )}
            <button onClick={() => changeInput(node.id, option, '')}>清空</button>
          </div>
          <p>
            数据源及凭证保存在当前浏览器，关闭页面后可恢复。清空输入将删除本地记录。
            {option === '订阅链接' ? '地址明文显示，由本机服务读取。' : '本地解析，最大 1 MiB。'}
          </p>
          {source?.refreshInfo && <p role="status">{source.refreshInfo}</p>}
          {!!source?.sourceGroups && (
            <p>
              来源包含 {source.sourceGroups} 个代理组。
              {!!source.requiredGroups?.length && <>已保留中转所需的 {source.requiredGroups.length} 个组。</>}
              使用顶部「导入工作流」可编辑完整分组。
            </p>
          )}
        </div>
      )}
      {kind === 'input' && !privateInput && (
        <button className="action importNow" onClick={() => edit({ option: '节点文本' })}>
          粘贴节点或导入文件
        </button>
      )}
      {kind === 'output' && (
        <button
          className="action addGroup"
          disabled={!incoming}
          onClick={() => {
            update({ insert: incoming?.id })
            current().add('group')
          }}
        >
          <Plus size={15} />
          添加代理组
        </button>
      )}
      {kind === 'output' && (
        <button
          className="action addGroup"
          disabled={!incoming}
          onClick={() => {
            if (!incoming) return
            const state = current()
            const before = state.nodes.find((n) => n.id === incoming.source)
            if (before?.data.kind === 'group') state.appendGroupList(before.id)
            else {
              update({ insert: incoming.id })
              current().add('group')
            }
          }}
        >
          <Plus size={15} />
          添加代理组列表
        </button>
      )}
      {kind === 'output' && (
        <button
          className="action addGroup"
          disabled={!incoming}
          onClick={() => {
            update({ insert: incoming?.id })
            current().add('rule')
          }}
        >
          <Route />
          添加规则
        </button>
      )}
      {kind === 'output' && !!result.rules.length && (
        <details className="groupPreview">
          <summary>分流规则 · {result.rules.length} 条</summary>
          <ol>
            {result.rules.map((rule, i) => (
              <li key={i}>{ruleLine(rule)}</li>
            ))}
          </ol>
        </details>
      )}
      <div className="summary">
        <Activity />
        {result.sample ? '示例预览' : '处理结果'}
        <ChevronRight />
        {result.issue ? '未就绪' : result.after.length + ' 条'}
      </div>
      {result.issue && <p className="problem">{result.issue}</p>}
      {result.dnsNotes?.map(note=><p key={note}>{note}</p>)}
      {(kind === 'group' || kind === 'output') &&
        result.groups
          .filter((g) => kind === 'output' || g.id === currentGroup)
          .map((g) => {
            const members = memberNames(g, names)
            return (
              <details key={g.id} className="groupPreview" open={g.id === currentGroup}>
                <summary>
                  <strong>{g.name}</strong> · {g.strategy} · {members.length} 项
                </summary>
                <ol>
                  {members.map((m) => (
                    <li key={m}>
                      {g.children.includes(m) && !['DIRECT', 'REJECT'].includes(m) && <b>组</b>}
                      {m}
                    </li>
                  ))}
                </ol>
              </details>
            )
          })}
      {unverified > 0 && (
        <p className="problem">
          {unverified} 条节点配置会跳过 TLS 证书验证，无法确认服务器身份。导出时会保留此设置。
        </p>
      )}
      {kind === 'output' && (
        <>
          {!result.issue && !result.sample && (
            <div className="report">
              <strong>基础兼容检查</strong>
              <div>
                {option} · {result.after.length} 条可导出
              </div>
              <div>
                代理组 {result.groups.length} 个 · 重名自动编号 {renamed} 条
              </div>
            </div>
          )}
          <p>{!incoming && '请先连接上游节点。'}导出节点、代理组和启用的规则，文件包含连接凭证。</p>
          <button
            className="action publish"
            disabled={!!result.issue || result.sample}
            onClick={() => download(node.id)}
          >
            下载配置
          </button>
        </>
      )}
      {kind !== 'input' && (
        <button className="action single" onClick={() => single(node.id)}>
          单步运行
        </button>
      )}
      <button
        className="delete"
        onClick={() => {
          select(node.id)
          current().remove()
        }}
      >
        <Trash2 />
        {kind === 'group' ? '删除整个代理组列表' : '删除节点'}
      </button>
    </aside>
  )
}
export function Menu() {
  const { menu, remove, copy, paste, clipboard } = useEditor()
  if (!menu) return null
  const n = current().nodes.find((item) => item.id === menu.id)
  const edge = current().edges.some((e) => e.selected)
  return (
    <div
      className="menu panel"
      style={{ left: menu.x, top: menu.y }}
      onClick={() => update({ menu: undefined })}
    >
      {n && (
        <>
          <button onClick={() => inspectNode(n.id)}>
            <SlidersHorizontal />
            节点属性
          </button>
          <button onClick={() => current().edit(n.id, { collapsed: !n.data.collapsed })}>
            <ChevronDown />
            {n.data.collapsed ? '展开' : '折叠'}
          </button>
          <button onClick={copy}>
            <Copy />
            复制 <kbd>Ctrl C</kbd>
          </button>
        </>
      )}
      {!n && !edge && (
        <button
          onClick={() => {
            dismiss()
            update({ library: true })
          }}
        >
          <Plus />
          添加单元
        </button>
      )}
      <button disabled={!clipboard} onClick={paste}>
        <Clipboard />
        粘贴 <kbd>Ctrl V</kbd>
      </button>
      {(n || edge) && (
        <button className="danger" onClick={remove}>
          {n ? <Trash2 /> : <Unplug />}
          {n ? '删除' : '断开连线'}
          <kbd>Del</kbd>
        </button>
      )}
    </div>
  )
}

export function StepList() {
  const { nodes, edges, inspect } = useEditor()
  const { results } = useContext(PreviewContext)
  const sorted: Step[] = []
  const seen = new Set<string>()
  function visit(n: Step) {
    if (seen.has(n.id)) return
    seen.add(n.id)
    edges.filter((e) => e.target === n.id).forEach((e) => visit(nodes.find((a) => a.id === e.source)!))
    sorted.push(n)
  }
  nodes.forEach(visit)
  return (
    <div className="steps">
      {sorted.map((n) => {
        const res = results.get(n.id)!
        const Icon = icons[n.data.kind]
        const next = edges
          .filter((e) => e.source === n.id)
          .map((e) => stepName(nodes.find((a) => a.id === e.target)!.data))
        return (
          <button
            key={n.id}
            className={'stepRow ' + (inspect === n.id ? 'highlight' : '')}
            style={tint(n.data.kind)}
            onClick={() => {
              select(n.id)
              inspectNode(n.id)
            }}
          >
            <span className="tile">
              <Icon />
            </span>
            <span>
              <strong>{stepName(n.data)}</strong>
              <small>
                {n.data.kind === 'group' ? groupItems(n.data).length + ' 个代理组' : n.data.option} ·{' '}
                {res.issue || res.after.length + ' 条'}
              </small>
              {next.length > 0 && <small>连接至 {next.join('、')}</small>}
            </span>
            <ChevronRight />
          </button>
        )
      })}
      {sorted.length > 0 && <p>切换到画布可调整连线</p>}
    </div>
  )
}
