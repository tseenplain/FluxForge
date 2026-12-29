import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Check, GripVertical, Plus, Route, Trash2, X } from 'lucide-react'
import { nodeNames } from './groups'
import type { Result } from './simulate'
import {
  canSkipResolve,
  localMatch,
  matchRule,
  parseRuleLine,
  ruleIssue,
  ruleLine,
  ruleTypes,
  type Rule,
} from './rules'
import './rules.css'
import { RuleShelf } from './RuleShelf'
import { addRules } from './ruleLibrary'

const blank = (): Rule => ({ type: 'DOMAIN-SUFFIX', value: '', target: 'DIRECT' })
const typeLabels = {
  DOMAIN: '完整域名',
  'DOMAIN-SUFFIX': '域名后缀',
  'DOMAIN-KEYWORD': '域名关键词',
  'IP-CIDR': 'IPv4 网段',
  'IP-CIDR6': 'IPv6 网段',
  GEOIP: 'IP 归属地',
  GEOSITE: '域名分类',
  'RULE-SET': '规则集',
  'DST-PORT': '目标端口',
  'DOMAIN-REGEX': '域名正则',
  NETWORK: '网络协议',
  'PROCESS-NAME': '进程名',
  AND: '逻辑与',
  OR: '逻辑或',
  NOT: '逻辑非',
  MATCH: '兜底规则',
}
const hints = {
  DOMAIN: 'www.example.com',
  'DOMAIN-SUFFIX': 'example.com',
  'DOMAIN-KEYWORD': 'example',
  'IP-CIDR': '192.0.2.0/24',
  'IP-CIDR6': '2001:db8::/32',
  GEOIP: 'CN',
  GEOSITE: 'cn',
  'RULE-SET': '原配置中的规则集名称',
  'DST-PORT': '443',
  'DOMAIN-REGEX': '^cdn',
  NETWORK: 'UDP',
  'PROCESS-NAME': 'example.exe',
  AND: '((NETWORK,UDP),(DST-PORT,443))',
  OR: '((DST-PORT,80),(DST-PORT,443))',
  NOT: '((NETWORK,TCP))',
  MATCH: '其余所有流量',
}

export function RulePreview({ rules }: { rules: Rule[] }) {
  const [input, setInput] = useState('')
  const hit = matchRule(rules, input)
  const partial = rules.some((r, i) => !r.disabled && !localMatch(r.type) && (hit < 0 || i < hit))
  return (
    <div className="rulePreview">
      <div className="ruleProbe">
        <strong>
          <Route />
          匹配模拟
        </strong>
        <input
          value={input}
          aria-label="模拟域名或 IP"
          placeholder="输入域名或 IP"
          onChange={(e) => setInput(e.target.value)}
        />
        <span role="status">
          {!input.trim()
            ? partial
              ? '仅模拟域名和 IP 网段，其他条件请在客户端验证'
              : '按顺序匹配，不发起网络请求'
            : hit < 0
              ? partial
                ? '本地条件未命中，另有客户端规则待判断'
                : '未命中'
              : (partial ? '跳过客户端条件后，命中第 ' : '命中第 ') +
                (hit + 1) +
                ' 条 → ' +
                rules[hit].target}
        </span>
      </div>
      {!rules.length && <p>暂无启用的规则。在右侧属性中添加分流规则。</p>}
      {rules.map((r, i) => (
        <div className={'ruleSummary' + (i === hit ? ' hit' : '')} key={i}>
          <span>{i + 1}</span>
          <b>{r.type}</b>
          <span>{r.value || '其余所有流量'}</span>
          <strong>{r.target}</strong>
        </div>
      ))}
    </div>
  )
}

function readBatch(text: string) {
  const rows: Rule[] = []
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim().replace(/^-\s+/, '')
    if (!line) continue
    try {
      rows.push(parseRuleLine(line))
    } catch {
      return { rows, error: '第 ' + (index + 1) + ' 行格式不正确，请检查类型、条件和目标' }
    }
  }
  return { rows, error: '' }
}

function RuleDialog({
  initial,
  parent,
  save,
  close,
}: {
  initial: Rule[]
  parent?: Result
  save: (rules: Rule[]) => void
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [rows, setRows] = useState<Rule[]>(() => (initial.length ? initial : [blank()]))
  const [browse, setBrowse] = useState(false)
  const [active, setActive] = useState(0)
  const [text, setText] = useState<string>()
  const groups = parent?.groups.map((g) => g.name) ?? []
  const nodes = parent ? nodeNames(parent.after, parent.groups, true) : []
  const targets = ['DIRECT', 'REJECT', ...groups, ...nodes]
  const batch = text === undefined ? undefined : readBatch(text)
  if (batch)
    for (const r of batch.rows)
      if (r.type === 'RULE-SET') {
        const prior = rows.find((old) => old.type === r.type && old.value === r.value)
        if (prior?.remote) r.remote = prior.remote
      }
  const current = batch?.rows ?? rows
  const problem = batch?.error || ruleIssue(current, targets)
  const untouched = !initial.length && !batch && rows.length === 1 && ruleLine(rows[0]) === ruleLine(blank())
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  const change = (i: number, patch: Partial<Rule>) =>
    setRows(
      rows.map((r, j) =>
        i === j
          ? { ...r, ...patch, ...(patch.type && patch.type !== r.type ? { remote: undefined } : {}) }
          : r,
      ),
    )
  function move(from: number, to: number) {
    if (from === to || !rows[from] || !rows[to]) return
    const next = rows.slice()
    next.splice(to, 0, ...next.splice(from, 1))
    setRows(next)
    setActive(to)
  }
  function add() {
    const next = rows.slice()
    const last = rows.findIndex((r) => !r.disabled && r.type === 'MATCH')
    const index = last < 0 ? rows.length : last
    next.splice(index, 0, blank())
    setRows(next)
    setActive(index)
    requestAnimationFrame(() => dialog.current?.querySelector<HTMLInputElement>('.ruleFields input')?.focus())
  }
  return (
    <dialog
      className="workflowImport ruleDialog"
      aria-label="编辑分流规则"
      ref={dialog}
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="importHeading">
        <h2>分流规则</h2>
        <button className="icon" aria-label="关闭规则编辑" onClick={close}>
          <X />
        </button>
      </div>
      <p>从上到下匹配，命中第一条后停止。拖动手柄调整优先级。</p>
      <div className="ruleToolbar">
        {!batch && (
          <button aria-pressed={browse} onClick={() => setBrowse(!browse)}>
            规则库
          </button>
        )}
        <button
          aria-pressed={!batch && !browse}
          disabled={!!batch?.error}
          onClick={() => {
            if (batch) {
              setRows(batch.rows)
              setActive(0)
              setText(undefined)
            }
            setBrowse(false)
          }}
        >
          可视化
        </button>
        <button
          aria-pressed={!!batch}
          onClick={() => {
            setBrowse(false)
            if (!batch) setText(untouched ? '' : rows.map(ruleLine).join('\n'))
          }}
        >
          批量编辑
        </button>
        {!batch && !browse && (
          <button onClick={add}>
            <Plus />
            添加一条
          </button>
        )}
      </div>
      {browse ? (
        <RuleShelf
          targets={targets}
          apply={(items) => {
            const next = addRules(untouched ? [] : rows, items, targets)
            setRows(next)
            setActive(0)
            setBrowse(false)
          }}
        />
      ) : batch ? (
        <>
          <textarea
            aria-label="批量规则"
            spellCheck={false}
            value={text}
            placeholder={'DOMAIN-SUFFIX,example.com,DIRECT\nMATCH,REJECT'}
            onChange={(e) => setText(e.target.value)}
          />
          <p>每行一条，例如 DOMAIN-SUFFIX,example.com,DIRECT。行首加 # 可停用该条。</p>
        </>
      ) : (
        <div className="ruleList">
          {!rows.length && <p>列表为空，点击「添加一条」开始。</p>}
          {rows.map((r, i) => (
            <div
              className={'ruleRow' + (i === active ? ' selected' : '')}
              key={i}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                const s = e.dataTransfer.getData('application/fluxforge-rule')
                if (s) move(Number(s), i)
              }}
            >
              <div className="ruleLine">
                <span
                  draggable
                  title="拖动排序"
                  onDragStart={(e) => e.dataTransfer.setData('application/fluxforge-rule', String(i))}
                >
                  <GripVertical />
                </span>
                <input
                  type="checkbox"
                  aria-label={'启用第 ' + (i + 1) + ' 条'}
                  checked={!r.disabled}
                  onChange={(e) => change(i, { disabled: !e.target.checked })}
                />
                <button
                  className="ruleTitle"
                  title={ruleLine(r)}
                  aria-label={'编辑第 ' + (i + 1) + ' 条'}
                  onClick={() => setActive(i)}
                >
                  <small>{i + 1}</small>
                  <b>{r.type}</b>
                  <span>{r.value || (r.type === 'MATCH' ? '其余所有流量' : '待填写')}</span>
                  <strong>{r.target}</strong>
                </button>
                <button aria-label={'上移第 ' + (i + 1) + ' 条'} disabled={!i} onClick={() => move(i, i - 1)}>
                  <ArrowUp />
                </button>
                <button
                  aria-label={'下移第 ' + (i + 1) + ' 条'}
                  disabled={i === rows.length - 1}
                  onClick={() => move(i, i + 1)}
                >
                  <ArrowDown />
                </button>
                <button
                  aria-label={'删除第 ' + (i + 1) + ' 条'}
                  onClick={() => {
                    setRows(rows.filter((_, j) => i !== j))
                    setActive(Math.max(0, Math.min(i, rows.length - 2)))
                  }}
                >
                  <Trash2 />
                </button>
              </div>
              {active === i && (
                <div className="ruleFields">
                  <label>
                    规则类型
                    <select
                      value={r.type}
                      onChange={(e) => {
                        const type = e.target.value as Rule['type']
                        change(i, {
                          type,
                          value: type === 'MATCH' ? '' : r.value,
                          noResolve: canSkipResolve(type) && r.noResolve,
                        })
                      }}
                    >
                      {ruleTypes.map((t) => (
                        <option key={t} value={t}>
                          {typeLabels[t]} · {t}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    匹配内容
                    <input
                      disabled={r.type === 'MATCH'}
                      maxLength={4096}
                      placeholder={hints[r.type]}
                      value={r.value}
                      onChange={(e) => change(i, { value: e.target.value.trim() })}
                    />
                  </label>
                  <label>
                    目标策略
                    <select value={r.target} onChange={(e) => change(i, { target: e.target.value })}>
                      {!targets.includes(r.target) && <option value={r.target}>失效 · {r.target}</option>}
                      <option value="DIRECT">DIRECT · 直连</option>
                      <option value="REJECT">REJECT · 拒绝</option>
                      {!!groups.length && (
                        <optgroup label="代理组">
                          {groups.map((g) => (
                            <option key={g}>{g}</option>
                          ))}
                        </optgroup>
                      )}
                      {!!nodes.length && (
                        <optgroup label="节点">
                          {nodes.map((n) => (
                            <option key={n}>{n}</option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  </label>
                  {r.remote && (
                    <>
                      <label>
                        远程规则 URL
                        <input
                          value={r.remote.url}
                          onChange={(e) => change(i, { remote: { ...r.remote!, url: e.target.value } })}
                        />
                      </label>
                      <label>
                        更新秒数
                        <input
                          type="number"
                          min={60}
                          max={604800}
                          value={r.remote.interval}
                          onChange={(e) =>
                            change(i, { remote: { ...r.remote!, interval: Number(e.target.value) } })
                          }
                        />
                      </label>
                      <label>
                        规则格式
                        <select
                          value={r.remote.behavior}
                          onChange={(e) =>
                            change(i, {
                              remote: {
                                ...r.remote!,
                                behavior: e.target.value as NonNullable<Rule['remote']>['behavior'],
                              },
                            })
                          }
                        >
                          <option>domain</option>
                          <option>ipcidr</option>
                          <option>classical</option>
                        </select>
                      </label>
                    </>
                  )}
                  {canSkipResolve(r.type) && (
                    <label className="noResolve">
                      <input
                        type="checkbox"
                        checked={!!r.noResolve}
                        onChange={(e) => change(i, { noResolve: e.target.checked })}
                      />
                      不解析域名（Mihomo）
                    </label>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {!browse && !untouched && problem && <p role="alert">{problem}</p>}
      <footer>
        <span>
          已启用 {current.filter((r) => !r.disabled).length} / {current.length} 条
        </span>
        <button className="action" onClick={close}>
          取消
        </button>
        <button className="action publish" disabled={!!problem || browse} onClick={() => save(current)}>
          <Check />
          应用规则
        </button>
      </footer>
    </dialog>
  )
}

export function RulePanel({
  rules,
  parent,
  apply,
}: {
  rules: Rule[]
  parent?: Result
  apply: (rules: Rule[]) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button className="action addGroup" onClick={() => setOpen(true)}>
        <Route />
        {rules.length ? '编辑规则' : '添加规则'}
      </button>
      <p>
        {rules.length ? '共 ' + rules.length + ' 条，按顺序匹配。' : '可按域名或 IP 网段分流。'}
        {!parent && '请先连接上游单元。'}
      </p>
      {open && (
        <RuleDialog
          initial={rules}
          parent={parent}
          close={() => setOpen(false)}
          save={(next) => {
            apply(next)
            setOpen(false)
          }}
        />
      )}
    </>
  )
}
