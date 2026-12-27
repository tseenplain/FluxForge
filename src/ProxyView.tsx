import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDownRight,
  Ban,
  Check,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Globe2,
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
import type { Row } from './simulate'
import './proxyView.css'

type Props = {
  hasRules: boolean
  rows: Row[]
  groups: Group[]
  query: string
  setQuery: (s: string) => void
  flags: Record<string, ReactNode>
  focus?: GroupFocus
  choices: Map<string, string>
  choose: (key: string, name: string) => void
  editGroup: (id: string) => void
}
const icons = { 手动选择: MousePointer2, 自动测速: Zap, 故障转移: ShieldCheck, 负载均衡: Shuffle }

// 删除一行后后续行会复用旧序号，不能把模拟选择转移给其他组。
const choiceKey = (g: Group) => JSON.stringify([g.id, g.name])

export function ProxyView({
  hasRules,
  rows,
  groups,
  query,
  setQuery,
  flags,
  focus,
  choices,
  choose,
  editGroup,
}: Props) {
  const current = focus && rowId(focus.id, focus.index)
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
  const initial = groups.find((g) => g.id === current)?.id ?? sections[0]?.id
  const [expanded, setExpanded] = useState(() => new Set([initial]))
  const headers = useRef(new Map<string, HTMLButtonElement>())
  const filter = query.trim().toLowerCase()
  useEffect(() => {
    if (!current) return
    setExpanded(new Set([current]))
    const frame = requestAnimationFrame(() =>
      headers.current.get(current)?.scrollIntoView({ block: 'start' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [focus, current])
  const matches = (s: string) => s.toLowerCase().includes(filter)
  const visible = sections
    .map((section) => {
      const hits =
        !filter || matches(section.label + ' ' + (section.group?.strategy ?? ''))
          ? section.members
          : section.members.filter((name) => {
              const row = byName.get(name)
              return (
                matches(name) || (row && matches([row.protocol, row.region, row.server, row.port].join(' ')))
              )
            })
      return { ...section, hits }
    })
    .filter((s) => s.hits.length > 0)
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
                              {row.region !== '未知' && <span>{row.region}</span>}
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
                    <div key={name} className={'proxyTile' + (active ? ' picked' : '')}>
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
