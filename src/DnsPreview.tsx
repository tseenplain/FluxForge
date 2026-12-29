import { useContext, useMemo, useState } from 'react'
import { Braces, List, Server, Route } from 'lucide-react'
import { stringify } from 'yaml'
import { useEditor } from './editor'
import { PreviewContext } from './parts'
import { previewDns } from './simulate'
import './dnsPreview.css'

type Dict = Record<string, unknown>
const object = (v: unknown): v is Dict => !!v && typeof v === 'object' && !Array.isArray(v)
const display = (value: unknown): string =>
  Array.isArray(value)
    ? value.map(display).join('、')
    : object(value)
      ? JSON.stringify(value)
      : String(value ?? '')
const groups = [
  ['nameserver', '主解析'],
  ['fallback', '备用解析'],
  ['default-nameserver', '引导解析'],
  ['proxy-server-nameserver', '代理节点解析'],
  ['direct-nameserver', '直连解析'],
]
function details(config: Dict, sing: boolean) {
  const servers: { label: string; value: string; tag: string }[] = []
  const policies: { label: string; value: string }[] = []
  if (sing) {
    if (Array.isArray(config.servers))
      config.servers.forEach((item, i) => {
        const server: Dict = object(item) ? item : { address: item }
        const host = display(server.server ?? server.address)
        const port = server.server_port
        const endpoint = port && host.includes(':') ? '[' + host + ']' : host
        const value = endpoint + (port ? ':' + display(port) : '') + display(server.path)
        servers.push({
          label: display(server.tag) || '服务器 ' + (i + 1),
          value: value || display(server.type),
          tag: [display(server.type).toUpperCase(), server.detour ? '经由 ' + display(server.detour) : '']
            .filter(Boolean)
            .join(' · '),
        })
      })
    if (Array.isArray(config.rules))
      config.rules.forEach((rule, i) => {
        if (!object(rule)) return
        const { server, action, ...conditions } = rule
        const label = Object.entries(conditions)
          .map(([key, v]) => key + ' ' + display(v))
          .join(' · ')
        policies.push({ label: label || '规则 ' + (i + 1), value: display(server ?? action ?? rule) })
      })
  } else {
    for (const [key, label] of groups) {
      const values = config[key]
      if (values === undefined) continue
      for (const value of Array.isArray(values) ? values : [values])
        servers.push({ label, value: display(value), tag: '' })
    }
    for (const key of ['nameserver-policy', 'proxy-server-nameserver-policy']) {
      const map = config[key]
      if (object(map))
        for (const [pattern, v] of Object.entries(map))
          policies.push({
            label: (key.startsWith('proxy-') ? '代理节点 · ' : '') + pattern,
            value: display(v),
          })
    }
  }
  return { servers, policies }
}

export function DnsPreview({ currentId }: { currentId?: string }) {
  const { nodes, edges } = useEditor()
  const { results } = useContext(PreviewContext)
  const [chosen, choose] = useState('')
  const [raw, setRaw] = useState(false)
  const candidates = nodes.filter((n) => n.data.kind === 'output' || n.data.kind === 'dns')
  const downstream = new Set([currentId])
  for (const id of downstream) for (const edge of edges) if (edge.source === id) downstream.add(edge.target)
  const target =
    candidates.find((n) => n.id === chosen) ||
    candidates.find((n) => n.id === currentId) ||
    candidates.find((n) => n.data.kind === 'output' && downstream.has(n.id)) ||
    candidates[0]
  const result = target && results.get(target.id)
  const format = target?.data.kind === 'output' ? target.data.option : undefined
  const report = useMemo(() => result && previewDns(result, format), [result, format])
  const config = report?.config
  const code = useMemo(
    () =>
      !raw || !config
        ? ''
        : report.sing
          ? JSON.stringify({ dns: config }, null, 2)
          : stringify(
              { dns: config },
              { lineWidth: 0, defaultStringType: 'QUOTE_DOUBLE', defaultKeyType: 'PLAIN' },
            ),
    [raw, config, report?.sing],
  )
  if (!target || !report) return <p>请添加 DNS 配置单元或连接格式输出。</p>
  const { sing, notes, source, issue } = report
  const disabled = !format && target.data.option === '停用'
  const { servers, policies } = details(config ?? {}, sing)
  return (
    <div className="dnsView">
      <div className="dnsBar">
        <select aria-label="DNS 预览范围" value={target.id} onChange={(e) => choose(e.target.value)}>
          {candidates.map((n) => (
            <option key={n.id} value={n.id}>
              {n.data.name} · {n.data.option}
            </option>
          ))}
        </select>
        {disabled && <span>此单元已停用</span>}
        {config && (
          <>
            <strong>
              {sing ? 'Sing-box' : 'Mihomo'} · {source}
            </strong>
            {config.enable === false && <span>解析已关闭</span>}
            {typeof config.ipv6 === 'boolean' && <span>IPv6 {config.ipv6 ? '开启' : '关闭'}</span>}
            {config['enhanced-mode'] != null && <span>{display(config['enhanced-mode'])}</span>}
            {config.strategy != null && <span>{display(config.strategy)}</span>}
            {config.final != null && <span>默认 · {display(config.final)}</span>}
            <button onClick={() => setRaw(!raw)}>
              {raw ? <List /> : <Braces />}
              {raw ? '返回概览' : '配置片段'}
            </button>
          </>
        )}
      </div>
      {notes.map((note) => (
        <p className="dnsNotice" key={note}>
          {note}
        </p>
      ))}
      {issue ? (
        <p role="alert">{issue}</p>
      ) : !config ? (
        <p>
          {disabled
            ? '已停用此单元，未收到其他上游 DNS 配置。'
            : notes.length
              ? '此输出不写入 DNS 字段。'
              : '当前分支没有 DNS 配置。可从单元库添加，或在导入时勾选保留原配置。'}
        </p>
      ) : raw ? (
        <pre tabIndex={0} onKeyDown={(e) => e.stopPropagation()}>
          {code}
        </pre>
      ) : (
        <div className="dnsOverview">
          <article>
            <h4>
              <Server />
              解析服务器 <b>{servers.length}</b>
            </h4>
            {servers.map(({ label, value, tag }, i) => (
              <div key={i}>
                <span>{label}</span>
                <code>{value}</code>
                {tag && <small>{tag}</small>}
              </div>
            ))}
            {!servers.length && <p>没有显式配置解析服务器</p>}
          </article>
          <article>
            <h4>
              <Route />
              分域策略 <b>{policies.length}</b>
            </h4>
            {policies.map(({ label, value }, i) => (
              <div key={i}>
                <span>{label}</span>
                <code>{value}</code>
              </div>
            ))}
            {!policies.length && <p>未配置单独的域名规则</p>}
          </article>
        </div>
      )}
    </div>
  )
}
