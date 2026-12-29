import { useEffect, useRef, useState } from 'react'
import { Copy, QrCode, RefreshCw, Rss, X } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { useEditor } from './editor'
import { publicationSnapshot, useRuntime } from './runtime'
import { upstreamInputs } from './model'
import './publications.css'

type Item = {
  token: string
  workspace: string
  title: string
  output: string
  name: string
  format: string
  count: number
  minutes: number
  next: string
  updated: string
  error?: string
  remote: boolean
}
const intervals = [
  [0, '手动刷新'],
  [1, '每分钟'],
  [15, '每 15 分钟'],
  [60, '每小时'],
  [360, '每 6 小时'],
  [720, '每 12 小时'],
  [1440, '每天'],
  [10080, '每周'],
] as const
function interval(minutes: number, change: (value: number) => void, label: string) {
  return (
    <select value={minutes} aria-label={label} onChange={(e) => change(Number(e.target.value))}>
      {intervals.map(([n, title]) => (
        <option value={n} key={n}>
          {title}
        </option>
      ))}
    </select>
  )
}
const date = (v: string) =>
  new Date(v).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
function ownerKey() {
  const key = 'ff-publication-owner'
  const existing = localStorage.getItem(key)
  if (existing) return existing
  const value = crypto.randomUUID()
  localStorage.setItem(key, value)
  return value
}

export function Publications({ close }: { close: () => void }) {
  const graph = useEditor()
  const { results, running } = useRuntime()
  const outputs = graph.nodes.filter((n) => n.data.kind === 'output')
  const [id, setId] = useState(
    outputs.find((n) => n.selected || n.id === graph.inspect)?.id ?? outputs[0]?.id ?? '',
  )
  const output = outputs.find((n) => n.id === id)
  const result = results.get(id)
  const remote = upstreamInputs(graph, id).some(
    (key) => graph.nodes.find((n) => n.id === key)?.data.option === '订阅链接',
  )
  const [items, setItems] = useState<Item[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [qr, setQr] = useState('')
  const [revoking, setRevoking] = useState('')
  const [minutes, setMinutes] = useState<number>()
  const dialog = useRef<HTMLDialogElement>(null)
  const active = items.find((i) => i.workspace === graph.workspace && i.output === id)
  const period = remote ? (minutes ?? active?.minutes ?? 0) : 0
  async function request(action: string, item?: Item, delay?: number) {
    setBusy(true)
    setError('')
    setInfo('')
    try {
      const body = {
        action,
        owner: ownerKey(),
        token: item?.token,
        minutes: delay,
        ...(action === 'publish'
          ? { workspace: graph.workspace, output: id, snapshot: publicationSnapshot(id) }
          : {}),
      }
      const response = await fetch('/api/v1/publications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-FluxForge': 'local' },
        body: JSON.stringify(body),
      })
      if (!response.ok || !response.headers.get('Content-Type')?.includes('application/json'))
        throw Error(
          response.status === 400 ? '发布内容无效或超过 48 MiB' : '发布服务不可用，请检查 Go 服务和访问来源',
        )
      const data: { items: Item[]; error: string } = await response.json()
      setItems(data.items.sort((a, b) => b.updated.localeCompare(a.updated)))
      if (data.error) throw Error(data.error)
      setRevoking('')
      if (action === 'publish' || action === 'schedule') setMinutes(undefined)
      setInfo(
        (
          {
            publish: item ? '已更新，原链接保持不变' : '已发布，可复制订阅链接',
            refresh: '已刷新发布内容',
            schedule: '刷新周期已保存',
            revoke: '订阅已撤销，旧链接已失效',
          } as Record<string, string>
        )[action] ?? '',
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败')
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    void request('list')
    return () => el.close()
  }, [])
  const disabled = running || !result || !!result.issue || result.sample
  return (
    <dialog
      className="workflowImport publications"
      ref={dialog}
      aria-labelledby="publication-title"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="pubLine">
        <Rss />
        <h2 id="publication-title">订阅发布</h2>
        <button className="icon" aria-label="关闭订阅发布" onClick={close}>
          <X />
        </button>
      </div>
      <p>
        发布会将选中分支的配置、来源地址和凭证保存到当前服务。草稿修改需重新发布。持有链接的人可以读取完整配置。
      </p>
      <fieldset disabled={busy}>
        {result?.dnsNotes?.map(note=><p key={note}>{note}</p>)}
        <div className="pubForm">
          <label>
            当前工程 · {graph.title}
            <select
              aria-label="发布输出"
              value={id}
              onChange={(e) => {
                setId(e.target.value)
                setMinutes(undefined)
              }}
            >
              {outputs.map((o, i) => (
                <option key={o.id} value={o.id}>
                  {i + 1} · {o.data.name} · {o.data.option}
                </option>
              ))}
            </select>
          </label>
          {remote && <label>刷新周期{interval(period, setMinutes, '发布刷新周期')}</label>}
          <button
            className="action publish"
            disabled={disabled}
            onClick={() => request('publish', active, period)}
          >
            {active ? '更新发布' : '发布订阅'}
          </button>
        </div>
        <p>
          {!output
            ? '请先添加格式输出。'
            : result?.issue ||
              (result?.sample
                ? '示例节点无法发布，请导入真实来源。'
                : '当前 ' +
                  (result?.after.length ?? 0) +
                  ' 个节点' +
                  (active ? ' · 已发布 ' + active.count + ' 个' : '') +
                  (remote ? ' · 服务运行时可定时刷新' : ' · 静态输入，更新需重新发布'))}
        </p>
        <div className="pubLine">
          <strong>本浏览器发布的订阅 · {items.length}</strong>
          <button onClick={() => request('list')}>
            <RefreshCw />
            刷新列表
          </button>
        </div>
        {busy && <p role="status">正在处理…</p>}
        {error && <p role="alert">{error}</p>}
        {info && <p role="status">{info}</p>}
        {!busy && !error && !items.length && <p>暂无订阅。发布后可复制固定链接或查看二维码。</p>}
        {items.map((item) => {
          const url = location.origin + '/api/v1/sub/' + item.token
          return (
            <article key={item.token} className={item === active ? 'current' : ''}>
              <strong>
                {item.title} / {item.name}
              </strong>
              <p>
                {item.format} · {item.count} 个节点 · 更新于 {date(item.updated)}
              </p>
              <div className="pubLine">
                <input readOnly aria-label="固定订阅链接" value={url} onFocus={(e) => e.target.select()} />
                <button
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(url)
                      setInfo('已复制订阅链接')
                    } catch {
                      setError('请选中链接手动复制')
                    }
                  }}
                >
                  <Copy />
                  复制链接
                </button>
                <button
                  aria-label="订阅二维码"
                  title="订阅二维码"
                  onClick={() => setQr(qr === item.token ? '' : item.token)}
                >
                  <QrCode />
                </button>
              </div>
              {qr === item.token && (
                <div className="pubQr">
                  <QRCodeSVG value={url} size={164} marginSize={4} />
                  <p>二维码包含完整订阅链接。127.0.0.1 和 localhost 地址仅限本机访问。</p>
                </div>
              )}
              <div className="pubLine pubActions">
                {item.remote && (
                  <>
                    {interval(item.minutes, (n) => request('schedule', item, n), '已发布刷新周期')}
                    <button onClick={() => request('refresh', item)}>立即刷新</button>
                  </>
                )}
                {revoking === item.token ? (
                  <>
                    <button onClick={() => setRevoking('')}>取消</button>
                    <button className="danger" onClick={() => request('revoke', item)}>
                      确认撤销
                    </button>
                  </>
                ) : (
                  <button className="danger" onClick={() => setRevoking(item.token)}>
                    撤销订阅
                  </button>
                )}
              </div>
              {!!item.minutes && <p>下次刷新 {date(item.next)}</p>}
              {item.error && <p role="alert">上次刷新失败，继续使用旧配置 · {item.error}</p>}
            </article>
          )
        })}
      </fieldset>
      <p>管理权限仅保存在此浏览器。清除网站数据前请先撤销不再使用的订阅，删除工程不会停止发布。</p>
    </dialog>
  )
}
