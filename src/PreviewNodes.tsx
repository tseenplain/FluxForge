import { useEffect, useRef, useState } from 'react'
import { useEditor } from './editor'
import { upstreamInputs } from './model'
import { manageRows, useRuntime } from './runtime'
import type { Row } from './simulate'

export type NodeAction =
  | { mode: 'add' | 'paste'; text?: string }
  | { mode: 'copy'; text: string }
  | { mode: 'remove'; rows: Set<Row>; members: [string, string][] }

function pastedMembers(text: string) {
  if (['DIRECT', 'REJECT'].includes(text.trim())) return { names: [text.trim()], rows: false }
  if (text.includes('"fluxforgeMembers"')) {
    try {
      const data = JSON.parse(text)
      if (Array.isArray(data.fluxforgeMembers) && data.fluxforgeMembers.every((v: unknown) => typeof v === 'string'))
        return { names: data.fluxforgeMembers as string[], rows: !!data.proxies?.length }
    } catch {
      // 不完整的粘贴内容交由原解析器提示。
    }
  }
  return { names: [] as string[], rows: true }
}

const titles = { add: '添加节点', paste: '粘贴节点', copy: '复制节点', remove: '删除节点' }
const labels = {
  http: 'HTTP',
  socks5: 'SOCKS5',
  trojan: 'Trojan',
  vless: 'VLESS',
  vmess: 'VMess',
  ss: 'Shadowsocks',
  anytls: 'AnyTLS',
  tuic: 'TUIC',
  direct: '直连',
}

function NodeFields() {
  const [type, setType] = useState('http')
  const auth = type === 'http' || type === 'socks5'
  const uuid = type === 'vmess' || type === 'vless'
  return (
    <div className="nodeFields">
      <label>
        节点名称
        <input name="name" autoFocus required maxLength={128} />
      </label>
      <label>
        协议
        <select name="type" value={type} onChange={(e) => setType(e.target.value)}>
          {Object.entries(labels).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {type !== 'direct' && (
        <>
          <label>
            服务器地址
            <input name="server" required maxLength={255} placeholder="example.com" />
          </label>
          <label>
            端口
            <input name="port" required type="number" min={1} max={65535} placeholder="443" />
          </label>
          {auth && (
            <label>
              用户名（可选）
              <input name="username" autoComplete="off" />
            </label>
          )}
          {(uuid || type === 'tuic') && (
            <label>
              UUID
              <input name="uuid" required />
            </label>
          )}
          {!uuid && (
            <label>
              密码{auth && '（可选）'}
              <input name="password" type="password" required={!auth} autoComplete="new-password" />
            </label>
          )}
          {type === 'ss' && (
            <label>
              加密方式
              <select name="cipher">
                {[
                  'aes-256-gcm',
                  'aes-128-gcm',
                  'chacha20-ietf-poly1305',
                  '2022-blake3-aes-128-gcm',
                  'aes-256-cfb',
                ].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
          )}
          {(uuid || type === 'http') && (
            <label>
              TLS
              <select name="tls">
                <option value="off">关闭</option>
                <option value="on">开启</option>
              </select>
            </label>
          )}
          {type !== 'socks5' && type !== 'ss' && (
            <label>
              SNI（可选）
              <input name="sni" />
            </label>
          )}
        </>
      )}
    </div>
  )
}

export function NodeDialog({
  action,
  target,
  close,
}: {
  action: NodeAction
  target: string
  close: (changed?: boolean) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const graph = useEditor()
  const sources = useRuntime((s) => s.sources)
  const ids = upstreamInputs(graph, target)
  const [id, setId] = useState(() => ids.find((id) => sources.get(id)?.rows) ?? ids[0])
  const [error, setError] = useState('')
  const [mode, setMode] = useState(action.mode)
  const [text, setText] = useState('text' in action ? (action.text ?? '') : '')
  const input = graph.nodes.find((n) => n.id === id)
  const adding = mode === 'add' || mode === 'paste'
  const groups = useRuntime((s) => s.results.get(target)?.groups) ?? []
  const pasted = pastedMembers(mode === 'paste' ? text : '')
  const [destination, setDestination] = useState(groups[0]?.name ?? '')
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    if (action.mode === 'copy') el.querySelector('textarea')?.select()
    return () => el.close()
  }, [action])
  return (
    <dialog
      ref={dialog}
      className="workflowImport previewEditor nodeDialog"
      aria-labelledby="node-action-title"
      onCancel={() => close()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (action.mode === 'copy') return close()
          let content = text
          if (mode === 'add') {
            const fields = Object.fromEntries(new FormData(e.currentTarget))
            if (!String(fields.name).trim()) return setError('请输入节点名称')
            const proxy = { ...fields, tls: fields.tls ? fields.tls === 'on' : undefined }
            content = JSON.stringify({ proxies: [proxy] })
          }
          const layout = new Map(graph.nodes.find((n) => n.id === target)?.data.preview?.map((p) => [p.group, p]))
          const removing = action.mode === 'remove'
          const refs = removing ? action.members : pasted.names.map((name) => [destination, name])
          for (const [group, name] of refs) {
            const g = groups.find((g) => g.name === group)
            if (!g) return setError('请选择包含代理组的节点预览')
            if (!removing && g.children.includes(name) && !pasted.rows) return setError('该成员已在目标组中')
            const previous = layout.get(group)
            const added = new Set(previous?.added)
            const removed = new Set(previous?.removed)
            if (removing) {
              removed.add(name)
              added.delete(name)
            } else {
              removed.delete(name)
              added.add(name)
            }
            layout.set(group, { ...previous, group, added: [...added], removed: [...removed] })
          }
          const source = removing ? (action.rows.size ? { remove: action.rows } : null)
            : pasted.rows ? { id, text: content } : null
          const issue = manageRows(source, refs.length ? { target, preview: [...layout.values()] } : undefined)
          if (issue) setError(issue)
          else close(true)
        }}
      >
        <h2 id="node-action-title">{titles[mode]}</h2>
        {adding && (
          <>
            <div className="importModes">
              <button
                type="button"
                aria-pressed={mode === 'add'}
                onClick={() => {
                  setMode('add')
                  setError('')
                }}
              >
                手动添加
              </button>
              <button
                type="button"
                aria-pressed={mode === 'paste'}
                onClick={() => {
                  setMode('paste')
                  setError('')
                }}
              >
                粘贴文本
              </button>
            </div>
            {!!pasted.names.length && <label>目标代理组
              <select value={destination} onChange={(e) => setDestination(e.target.value)}>
                {groups.map((g) => <option key={g.id}>{g.name}</option>)}
              </select>
            </label>}
            {pasted.rows && <label>
              目标节点输入
              <select
                value={id}
                onChange={(e) => {
                  setId(e.target.value)
                  setError('')
                }}
              >
                {ids.map((key, i) => (
                  <option value={key} key={key}>
                    {i + 1} · {graph.nodes.find((n) => n.id === key)?.data.name} ·{' '}
                    {sources.get(key)?.rows?.length ?? 0} 个节点
                  </option>
                ))}
              </select>
            </label>}
            {pasted.rows && input?.data.option !== '节点文本' && !sources.get(id)?.rows && (
              <p>添加后，此输入将切换为「节点文本」，替换示例或空来源。</p>
            )}
            {mode === 'add' ? (
              <NodeFields />
            ) : (
              <label>
                节点链接或配置
                <textarea
                  autoFocus
                  required
                  spellCheck={false}
                  placeholder="每行一个节点链接，或粘贴 Base64、Mihomo / Sing-box 配置"
                  value={text}
                  onChange={(e) => {
                    setText(e.target.value)
                    setError('')
                  }}
                />
              </label>
            )}
            {pasted.rows && <p>节点沿用当前工作流的分组、筛选和去重设置。重新导入或强制刷新来源会覆盖本页节点修改。</p>}
            {!!pasted.names.length && <p>将向目标组添加成员引用 · {pasted.names.join('、')}</p>}
          </>
        )}
        {action.mode === 'remove' && (
          <>
            {!!action.members.length && <p>仅移除下列组内引用，保留其他组中的成员和原代理组。</p>}
            {!!action.rows.size && <p>
              将从原节点输入删除所选的 {action.rows.size}{' '}
              个节点，同时更新所有下游代理组和导出。此操作无法通过画布撤销。
            </p>}
            <ul>
              {action.members.map(([group, name]) => <li key={JSON.stringify([group,name])}>{group} · {name}</li>)}
              {[...action.rows].map((row, i) => (
                <li key={i}>
                  {row.name} · {row.protocol} · {row.server || '直连'}
                </li>
              ))}
            </ul>
          </>
        )}
        {action.mode === 'copy' && (
          <>
            <p>浏览器未允许自动复制。请手动复制下方配置，其中包含节点凭证。</p>
            <textarea readOnly aria-label="节点配置" value={action.text} onFocus={(e) => e.target.select()} />
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          {mode !== 'copy' && (
            <button type="button" className="action" onClick={() => close()}>
              取消
            </button>
          )}
          <button type="submit" className="action publish">
            {mode === 'copy' ? '完成' : mode === 'remove' ? '确认删除' : '确认添加'}
          </button>
        </footer>
      </form>
    </dialog>
  )
}
