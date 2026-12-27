import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDownRight,
  Ban,
  Check,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Globe2,
  GripVertical,
  Route,
  Layers3,
  MousePointer2,
  Pencil,
  Search,
  ShieldCheck,
  Shuffle,
  Zap,
} from 'lucide-react'
import { memberNames, nodeNames, type Group } from './groups'
import { rowId, type GroupFocus } from './groupLayout'
import { canEditRow, type Row } from './simulate'
import './proxyView.css'

type Props = {
  listing: ReturnType<typeof proxyListing>
  checkbox: (row: Row | string, name: string) => ReactNode
  drag: (group: string, key: string) => React.HTMLAttributes<HTMLElement>
  rows: Row[]
  groups: Group[]
  query: string
  setQuery: (s: string) => void
  flags: Record<string, ReactNode>
  focus?: GroupFocus
  choices: Map<string, string>
  choose: (key: string, name: string) => void
  editGroup: (id: string) => void
  editRow: (row: Row) => void
}
const icons = { 手动选择: MousePointer2, 自动测速: Zap, 故障转移: ShieldCheck, 负载均衡: Shuffle }

export function Relay({ row, groups = [] }: { row: Row; groups?: Group[] }) {
  if (!row.dialer) return null
  const target = groups.find((g) => g.origin === row.dialer)?.name ?? row.dialer
  return <span className="relayTag" title={'dialer-proxy · 经由 ' + target} aria-label={'中转至 ' + target}>
    <Route /><span>{target}</span>
  </span>
}

// 删除一行后后续行会复用旧序号，不能把模拟选择转移给其他组。
const choiceKey = (g: Group) => JSON.stringify([g.id, g.name])

export function proxyListing(rows: Row[], groups: Group[], hasRules: boolean, query: string) {
  // The graph is evaluated in dependency order. Show groups in the subscription's order.
  const ordered = groups.some((g) => g.orderEdited) ? groups : [...groups].sort((a, b) => (a.sourceOrder ?? Infinity) - (b.sourceOrder ?? Infinity))
  const groupMap = new Map(groups.map((g) => [g.name, g]))
  const names = nodeNames(rows, groups, hasRules)
  const byName = new Map(names.map((name, i) => [name, rows[i]]))
  const used = new Set(groups.flatMap((g) => g.members))
  const others = names.filter((_, i) => !used.has(i))
  const sections: { id: string; label: string; members: string[]; group?: Group }[] = ordered.map((g) => ({
    id: g.id,
    label: g.name,
    members: memberNames(g, names),
    group: g,
  }))
  if (others.length)
    sections.push({ id: '', label: groups.length ? '未分组节点' : '全部节点', members: others })
  const filter = query.trim().toLowerCase()
  const matches = (s: string) => s.toLowerCase().includes(filter)
  const visible = sections
    .map((section) => {
      const hits =
        !filter || matches(section.label + ' ' + (section.group?.strategy ?? ''))
          ? section.members
          : section.members.filter((name) => {
              const row = byName.get(name)
              return (
                matches(name) || (row && matches([row.protocol, row.region, row.server, row.port, row.dialer].join(' ')))
              )
            })
      return { ...section, hits }
    })
    .filter((s) => s.hits.length > 0)
  const hits = new Set(visible.flatMap((s) => s.hits))
  return { sections, visible, names, byName, groupMap, filter, matches: rows.filter((_, i) => hits.has(names[i])) }
}

export function ProxyView({
  listing,
  checkbox,
  drag,
  rows,
  groups,
  query,
  setQuery,
  flags,
  focus,
  choices,
  choose,
  editGroup,
  editRow,
}: Props) {
  const { sections, visible, names, byName, groupMap, filter } = listing
  const current = focus && rowId(focus.id, focus.index)
  const initial = groups.find((g) => g.id === current)?.id ?? sections[0]?.id
  const [expanded, setExpanded] = useState(() => new Set([initial]))
  const headers = useRef(new Map<string, HTMLButtonElement>())
  useEffect(() => {
    if (!current) return
    setExpanded(new Set([current]))
    const frame = requestAnimationFrame(() =>
      headers.current.get(current)?.scrollIntoView({ block: 'start' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [focus, current])
  const all = sections.every((s) => expanded.has(s.id))
  function toggle(id: string) {
    const next = new Set(expanded)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setExpanded(next)
  }
  function jump(id: string) {
    setQuery('')
    setExpanded(new Set(expanded).add(id))
    requestAnimationFrame(() => {
      const el = headers.current.get(id)
      el?.focus({ preventScroll: true })
      el?.scrollIntoView({ block: 'start' })
    })
  }
  function selected(g: Group) {
    const list = memberNames(g, names)
    const pick = choices.get(choiceKey(g))
    return pick && list.includes(pick) ? pick : list[0]
  }
  return (
    <div className="proxyView">
      <div className="proxyTools">
        <strong>{groups.length ? groups.length + ' 个代理组' : '全部节点'}</strong>
        <span>{rows.length} 个节点</span>
        <small>
          {groups.some((g) => g.strategy === '手动选择')
            ? '点击成员模拟选择，不影响导出'
            : '仅预览配置，不发起测速'}
        </small>
        <label className="search">
          <Search />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索代理组或节点"
          />
        </label>
        {filter ? (
          <button onClick={() => setQuery('')}>清除搜索</button>
        ) : (
          !!groups.length && (
            <button onClick={() => setExpanded(all ? new Set() : new Set(sections.map((s) => s.id)))}>
              {all ? <ChevronsDownUp /> : <ChevronsUpDown />}
              {all ? '全部收起' : '全部展开'}
            </button>
          )
        )}
      </div>
      {!visible.length && <p>{filter ? '没有匹配的代理组或节点' : '暂无输出'}</p>}
      {visible.map(({ id, label, members, hits, group: g }) => {
        const open = !groups.length || !!filter || expanded.has(id)
        const manual = g?.strategy === '手动选择'
        const choice = manual ? selected(g) : undefined
        const Icon = g ? icons[g.strategy] : Layers3
        return (
          <div key={id} className={'proxySection' + (!groups.length ? ' plain' : '')}>
            {!!groups.length && (
              <div className="proxyHeading">
                <button
                  ref={(el) => {
                    if (el) headers.current.set(id, el)
                    else headers.current.delete(id)
                  }}
                  className="proxyHead"
                  aria-current={current === id ? 'true' : undefined}
                  disabled={!!filter}
                  aria-expanded={open}
                  onClick={() => toggle(id)}
                >
                  <span className={'strategyIcon ' + (manual ? 'manual' : '')}>
                    <Icon />
                  </span>
                  <strong title={label}>{label}</strong>
                  <span className="proxyCount">
                    {filter ? hits.length + '/' : ''}
                    {members.length}
                  </span>
                  <span className="strategyText">{g?.strategy}</span>
                  {choice && (
                    <span className="proxyChoice" title={'预览选择 · ' + choice}>
                      <Check />
                      {choice}
                    </span>
                  )}
                  {g && !manual && (
                    <span className="proxyChoice">
                      {g.interval} 秒{g.tolerance !== undefined ? ' · 容差 ' + g.tolerance + ' ms' : ''}
                    </span>
                  )}
                  <ChevronDown />
                </button>
                {g && !g.sourceOnly && (
                  <button
                    className="proxyEdit"
                    title={'编辑代理组 ' + label}
                    aria-label={'编辑代理组 ' + label}
                    onClick={() => editGroup(id)}
                  >
                    <Pencil />
                  </button>
                )}
              </div>
            )}
            {open && (
              <div className="proxyGrid">
                {hits.map((name) => {
                  const row = byName.get(name)
                  const child = groupMap.get(name)
                  const builtIn = name === 'DIRECT' ? '直连' : '拒绝'
                  const active = name === choice
                  const Glyph = child ? Layers3 : !row && name === 'REJECT' ? Ban : Globe2
                  const inner = (
                    <>
                      {row && flags[row.flag] ? (
                        <svg className="flag" viewBox="0 0 30 20">
                          {flags[row.flag]}
                        </svg>
                      ) : (
                        <Glyph />
                      )}
                      <span className="proxyDetails">
                        <strong title={name}>{name}</strong>
                        <span>
                          {row ? (
                            <>
                              <b className={'badge ' + row.protocol}>{row.protocol}</b>
                              {row.dialer ? <Relay row={row} groups={groups} /> : row.region !== '未知' && <span>{row.region}</span>}
                            </>
                          ) : child ? (
                            <>
                              <b>{child.strategy}</b>
                              <span>
                                {child.strategy === '手动选择'
                                  ? selected(child)
                                  : child.members.length + child.children.length + ' 个成员'}
                              </span>
                            </>
                          ) : (
                            builtIn
                          )}
                        </span>
                      </span>
                      {active && <Check className="proxyCheck" />}
                    </>
                  )
                  return (
                    <div key={name} className={'proxyTile' + (active ? ' picked' : '')} {...drag(g?.name ?? '', name)}>
                      <GripVertical className="rowGrip" aria-label="拖动排序" />
                      {checkbox(row ?? JSON.stringify([label, name]), name)}
                      {manual ? (
                        <button
                          className="proxyBody"
                          aria-pressed={active}
                          title={'模拟选择 ' + name + '，不改变导出'}
                          onClick={() => choose(choiceKey(g), name)}
                        >
                          {inner}
                        </button>
                      ) : (
                        <div className="proxyBody">{inner}</div>
                      )}
                      {row && canEditRow(row) && (
                        <button className="proxyJump" title={'编辑节点 ' + name} aria-label={'编辑节点 ' + name} onClick={() => editRow(row)}>
                          <Pencil />
                        </button>
                      )}
                      {child && (
                        <button
                          className="proxyJump"
                          title={'查看代理组 ' + name}
                          aria-label={'查看代理组 ' + name}
                          onClick={() => jump(child.id)}
                        >
                          <ArrowDownRight />
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
