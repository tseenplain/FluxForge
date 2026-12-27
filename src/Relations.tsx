import { useState } from 'react'
import { ArrowRight, Network, Route, Server, Globe, Search } from 'lucide-react'
import { memberNames, nodeNames } from './groups'
import type { Result } from './simulate'

export function Relations({ result }: { result: Result }) {
  const { after, groups, rules } = result
  const names = nodeNames(after, groups, !!rules.length)
  const rows = new Map(names.map((name, i) => [name, after[i]]))
  const relays = new Map(groups.map((g) => [g.origin ?? g.name, g.name]))
  const byName = new Map(groups.map((g) => [g.name, g]))
  const index = new Map(after.map((row, i) => [row.name, names[i]]))
  const [mode, setMode] = useState(rules.length ? '规则' : groups.length ? '代理组' : '节点')
  const [query, setQuery] = useState('')
  const [trail, setTrail] = useState<string[]>([])
  const chained = names.filter((name) => rows.get(name)?.dialer)
  const lists: Record<string, string[]> = {
    规则: rules.map((r, i) => '第 ' + (i + 1) + ' 条 · ' + r.type + ' ' + r.value),
    代理组: groups.map((g) => g.name),
    节点: names,
    中转: chained,
  }
  const items = lists[mode]
    .map((title, i) => ({ title, name: mode === '规则' ? rules[i].target : title }))
    .filter(({ name, title }) =>
      (title + ' ' + name + ' ' + (rows.get(name)?.dialer ?? ''))
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    )
  const root = items.find((item) => item.title === trail[0]) ?? items[0]
  const path: string[] = []
  const columns = []
  if (root) {
    let name = root.name
    while (name && !path.includes(name)) {
      path.push(name)
      const g = byName.get(name)
      const row = rows.get(name)
      const next = row?.dialer
      const targets = g
        ? memberNames(g, names)
        : next
          ? [next === 'DIRECT' ? next : (relays.get(next) ?? index.get(next) ?? next)]
          : []
      const active =
        trail[0] === root.title && targets.includes(trail[path.length]) ? trail[path.length] : targets[0]
      const Icon = g ? Network : row ? Server : Globe
      const prefix = [root.title, ...path.slice(1)]
      columns.push(
        <section key={name}>
          <header>
            <Icon />
            <strong title={name}>{name}</strong>
          </header>
          <small>
            {g
              ? g.strategy + ' · ' + targets.length + ' 个成员'
              : row
                ? row.protocol + (next ? ' · 经由前置代理' : ' · 终点')
                : name === 'DIRECT'
                  ? '直连'
                  : '内置策略'}
          </small>
          {targets.map((target) => (
            <button
              key={target}
              aria-pressed={target === active}
              disabled={prefix.includes(target) && target === name}
              onClick={() => setTrail([...prefix, target])}
            >
              {next ? <Route /> : byName.has(target) ? <Network /> : <Server />}
              <span title={target}>{target}</span>
              <ArrowRight />
            </button>
          ))}
        </section>,
      )
      name = active
    }
  }
  return (
    <div className="relations">
      <nav>
        {Object.entries(lists).map(([key, list]) => (
          <button
            key={key}
            aria-pressed={key === mode}
            onClick={() => {
              setMode(key)
              setQuery('')
              setTrail([])
            }}
          >
            {key} {list.length}
          </button>
        ))}
        <label className="search">
          <Search />
          <input
            type="search"
            placeholder="搜索关系"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <small>点击成员展开路径 · 仅展示配置关系</small>
      </nav>
      {root ? (
        <div className="paths">
          <section>
            <header>
              <Route />
              {mode}入口
            </header>
            {items.map((item) => (
              <button key={item.title} aria-pressed={item === root} onClick={() => setTrail([item.title])}>
                <span title={item.title}>{item.title}</span>
                <ArrowRight />
              </button>
            ))}
          </section>
          {columns}
        </div>
      ) : (
        <p>没有匹配的{mode}</p>
      )}
    </div>
  )
}
