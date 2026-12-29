import { useState } from 'react'
import { collections, online, plainRule, readCollection } from './ruleLibrary'
import { readInput } from './runtime'
import type { Rule } from './rules'

export function RuleShelf({ targets, apply }: { targets: string[]; apply: (rows: Rule[]) => void }) {
  const [target, setTarget] = useState(targets[2] ?? 'DIRECT')
  const [category, setCategory] = useState('全部')
  const [q, setQ] = useState('')
  const [remote, select] = useState(online[0])
  const [interval, setInterval] = useState(86400)
  const [list, setList] = useState<ReturnType<typeof readCollection>>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  const [page, setPage] = useState(0)
  const [picked, setPicked] = useState(new Set<number>())
  const matches = (s: string) => s.toLowerCase().includes(q.trim().toLowerCase())
  const local = collections.filter(
    (c) => (category === '全部' || category === c.category) && matches([c.name, ...c.values].join(' ')),
  )
  const web = online.filter((c) => ['全部', '在线规则集'].includes(category) && matches(c.name + ' ' + c.id))
  const hits =
    list?.rules
      .map((r, i) => ({ r, i }))
      .filter(({ r }) => r.value.toLowerCase().includes(filter.trim().toLowerCase())) ?? []
  function submit(rows: Rule[]) {
    try {
      apply(rows.map((r) => ({ ...r, target })))
      setError('')
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const visible = hits.slice(page * 100, page * 100 + 100)
  function reset() {
    setError('')
    setList(undefined)
    setFilter('')
    setPage(0)
    setPicked(new Set())
  }
  async function fetchList() {
    setBusy(true)
    reset()
    try {
      setList(readCollection(await readInput('订阅链接', remote.url), target, remote.behavior))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="shelf">
      <div className="shelfFilters">
        <input
          type="search"
          placeholder="搜索名称、域名或规则集"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select aria-label="规则分类" value={category} onChange={(e) => setCategory(e.target.value)}>
          {[...new Set(['全部', ...collections.map((c) => c.category), '在线规则集'])].map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <label>
          目标
          <select aria-label="规则库目标" value={target} onChange={(e) => setTarget(e.target.value)}>
            {targets.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="shelfGrid">
        {local.map((c) => (
          <button key={c.name} onClick={() => submit(c.values.map((v) => plainRule(v, target)))}>
            <strong>{c.name}</strong>
            <small>
              {c.category} · {c.values.length} 条
            </small>
            <span>{c.values.join(' · ')}</span>
          </button>
        ))}
        {web.map((c) => (
          <button
            disabled={busy}
            key={c.id}
            aria-pressed={c.id === remote.id}
            onClick={() => {
              reset()
              select(c)
              setCategory('在线规则集')
            }}
          >
            <strong>{c.name}</strong>
            <small>在线 · {c.behavior}</small>
            <span>{c.id}</span>
          </button>
        ))}
        {!local.length && !web.length && <p>没有匹配项</p>}
      </div>
      <p>
        点击本地规则包直接添加到兜底规则前，已有同条件条目保留。选择在线规则集可配置远程引用或读取具体条目。
      </p>
      <details open={category === '在线规则集' || undefined} className="remoteBox">
        <summary>在线规则集 · {remote.name} · Loyalsoldier / 自定义</summary>
        <fieldset disabled={busy}>
          <label>
            公开规则集 URL
            <input
              value={remote.url}
              onChange={(e) => {
                reset()
                select({ ...remote, url: e.target.value, name: '自定义', id: 'custom' })
              }}
            />
          </label>
          <div className="shelfFilters">
            <label>
              规则集标识
              <input
                maxLength={64}
                value={remote.id}
                onChange={(e) => select({ ...remote, id: e.target.value })}
              />
            </label>
            <label>
              规则格式
              <select
                value={remote.behavior}
                onChange={(e) => {
                  reset()
                  select({ ...remote, behavior: e.target.value as typeof remote.behavior })
                }}
              >
                <option>domain</option>
                <option>ipcidr</option>
                <option>classical</option>
              </select>
            </label>
            <label>
              更新间隔（秒）
              <input
                type="number"
                min={60}
                max={604800}
                value={interval}
                onChange={(e) => setInterval(Number(e.target.value))}
              />
            </label>
          </div>
          <p>
            远程引用仅限 Mihomo，由客户端更新。URL
            会写入画布和模板，请勿填写私有凭证。读取条目使用本地导入服务，限 1 MiB。
          </p>
          <div className="hubActions">
            <button className="action" onClick={fetchList}>
              {busy ? '正在读取…' : '在线读取'}
            </button>
            <button
              className="action"
              onClick={() => {
                if (
                  !/^[\w.-]+$/.test(remote.id) ||
                  !/^https?:\/\/[^\s]+$/.test(remote.url) ||
                  !Number.isInteger(interval) ||
                  interval < 60 ||
                  interval > 604800
                )
                  return setError('请检查 URL、标识和更新间隔（60–604800 秒）')
                submit([
                  {
                    type: 'RULE-SET',
                    value: remote.id,
                    target,
                    remote: { url: remote.url, behavior: remote.behavior, interval },
                  },
                ])
              }}
            >
              引用远程规则集
            </button>
          </div>
          {list && (
            <>
              <p>
                可用 {list.rules.length} 条 · 跳过 {list.skipped} 条 · 匹配 {hits.length} 条
              </p>
              <input
                type="search"
                placeholder="筛选远程条目"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value)
                  setPage(0)
                }}
              />
              <div className="remoteRows" key={page}>
                {visible.map(({ r, i }) => (
                  <label key={i}>
                    <input
                      type="checkbox"
                      checked={picked.has(i)}
                      onChange={() => {
                        const next = new Set(picked)
                        if (!next.delete(i)) next.add(i)
                        setPicked(next)
                      }}
                    />
                    {r.type} · {r.value}
                  </label>
                ))}
              </div>
              <div className="hubActions">
                {hits.length > 100 && (
                  <>
                    <button disabled={!page} onClick={() => setPage(page - 1)}>
                      上一页
                    </button>
                    <span>
                      {page + 1} / {Math.ceil(hits.length / 100)}
                    </span>
                    <button disabled={(page + 1) * 100 >= hits.length} onClick={() => setPage(page + 1)}>
                      下一页
                    </button>
                  </>
                )}
                <button onClick={() => setPicked(new Set([...picked, ...visible.map((h) => h.i)]))}>
                  全选本页
                </button>
                <button onClick={() => setPicked(new Set())}>清空</button>
                <button
                  className="action publish"
                  disabled={!picked.size}
                  onClick={() => submit(list.rules.filter((_, i) => picked.has(i)))}
                >
                  添加所选 {picked.size} 条
                </button>
              </div>
            </>
          )}
        </fieldset>
      </details>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
