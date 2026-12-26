import { findGroupRow, stepName } from './groupLayout'
import { useContext, useEffect, useState } from 'react'
import {
  ArrowLeftRight,
  Braces,
  ChevronDown,
  ChevronUp,
  Maximize2,
  LayoutGrid,
  Minimize2,
  Search,
  Table2,
  Terminal,
} from 'lucide-react'
import { IconButton, PreviewContext } from './parts'
import { focusGroup, useEditor } from './editor'
import type { Row } from './simulate'
import { ProxyView } from './ProxyView'
import { RulePreview } from './RuleEditor'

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
function Table({ rows }: { rows: Row[] }) {
  return (
    <table>
      <thead>
        <tr>
          {['#', '节点名称', '协议', '服务器地址', '端口', '地区'].map((t) => (
            <th key={t}>{t}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i}>
            <td>{i + 1}</td>
            <td>
              <span className="rowName">
                {flags[r.flag] && (
                  <svg className="flag" viewBox="0 0 30 20">
                    {flags[r.flag]}
                  </svg>
                )}
                {r.name}
              </span>
            </td>
            <td>
              <span className={'badge ' + r.protocol}>{r.protocol}</span>
            </td>
            <td>{r.server || '—'}</td>
            <td>{r.port || '—'}</td>
            <td>{r.region}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
const tabs = ['输出预览', '输入对比', '原始数据', '运行日志']
const icons = [LayoutGrid, ArrowLeftRight, Braces, Terminal]
export function Preview() {
  const { nodes, inspect, groupFocus } = useEditor()
  const { results, running } = useContext(PreviewContext)
  const [tab, setTab] = useState(0),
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
    if (routing) {
      setTab(0)
      setHidden(false)
      setQ('')
    }
  }, [routing, node?.id])
  const focus = groupFocus?.id === inspect ? groupFocus : undefined
  const [choices, setChoices] = useState(new Map<string, string>())
  // 主动定位到列表行时恢复卡片，普通节点切换仍沿用用户选择的视图。
  useEffect(() => {
    if (!focus) return
    setQ('')
    setTab(0)
    setHidden(false)
    setFull(false)
    setView(undefined)
  }, [focus])
  const cards =
    tab === 0 &&
    !routing &&
    (view ? view === 'cards' : node?.data.kind === 'output' || node?.data.kind === 'group')
  const matches = (r: Row) => Object.values(r).join(' ').toLowerCase().includes(q.trim().toLowerCase())
  const rows = res?.after.filter(matches) ?? []
  return (
    <section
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
              className={tab === i ? 'chosen' : ''}
              key={t}
              onClick={() => {
                setTab(i)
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
        {!hidden && tab === 0 && !routing && (
          <div className="viewSwitch">
            <IconButton tip="代理视图" active={cards} onClick={() => setView('cards')}>
              <LayoutGrid />
            </IconButton>
            <IconButton tip="表格视图" active={!cards} onClick={() => setView('table')}>
              <Table2 />
            </IconButton>
          </div>
        )}
        {!hidden && tab < 2 && !(routing && tab === 0) && (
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
      {!hidden && (
        <div className={'results' + (cards ? ' proxyResults' : '')} key={tab + '-' + node?.id}>
          {running ? (
            <p>正在运行…</p>
          ) : tab === 3 ? (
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
          ) : tab === 2 ? (
            <pre>{JSON.stringify(routing ? res.rules : res.after, null, 2)}</pre>
          ) : tab === 1 ? (
            <div className="compare">
              <article>
                输入 · {res.before.length}
                <Table rows={res.before.filter(matches)} />
              </article>
              <article>
                输出 · {res.after.length}
                <Table rows={rows} />
              </article>
            </div>
          ) : routing ? (
            <RulePreview rules={res.rules} />
          ) : cards ? (
            <ProxyView
              hasRules={!!res.rules.length}
              rows={res.after}
              groups={res.groups}
              query={q}
              setQuery={setQ}
              flags={flags}
              focus={focus}
              choices={choices}
              choose={(key, value) => setChoices(new Map(choices).set(key, value))}
              editGroup={(id) => {
                const target = findGroupRow(nodes, id)
                if (target) focusGroup(target.id, target.index)
              }}
            />
          ) : rows.length ? (
            <Table rows={rows} />
          ) : (
            <p>{q ? '没有匹配的节点' : '暂无输出'}</p>
          )}
        </div>
      )}
    </section>
  )
}
