import { useState } from 'react'
import { current, update } from './editor'
import type { Step } from './model'
import { expandOne } from './subflows'
import { flowRef, library, parseDocumentText, sourceCode } from './templates'
import { extensionFields } from './options'

export function SubflowPanel({ node }: { node: Step }) {
  const items = library()
  const flow = node.data.flow
  const item = items.find((t) => t.id === flow?.id)
  const [error, setError] = useState('')
  function select(id: string, version?: number) {
    try {
      const t = items.find((t) => t.id === id)
      if (!t) throw Error('模板已删除，仍可使用已固定的副本')
      current().edit(node.id, { flow: flowRef(t, version) })
      setError('')
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <>
      <label>
        引用模板
        <select value={flow?.id ?? ''} onChange={(e) => select(e.target.value)}>
          <option disabled value="">
            选择单输入、单输出模板
          </option>
          {flow && !item && <option value={flow.id}>{flow.draft.title}（离线副本）</option>}
          {items.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
      {flow && (
        <>
          {item && (
            <label>
              引用版本
              <select
                disabled={node.data.option === '跟随最新'}
                value={flow.version}
                onChange={(e) => select(flow.id, Number(e.target.value))}
              >
                {item.versions.map((_, i) => (
                  <option key={i} value={i + 1}>
                    v{i + 1}
                    {i === item.versions.length - 1 ? ' · 最新' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p>
            {flow.draft.title} · v{flow.version} · {flow.draft.nodes.length - 2} 个处理单元
          </p>
          <p>
            固定版本不会随库更新。跟随最新在点击「运行」时更新，发布快照始终固定。仅执行输入和输出之间的处理单元。
          </p>
          <button
            className="action addGroup"
            onClick={() => {
              try {
                const graph = expandOne(current(), node, true)
                current().checkpoint()
                update({ ...graph, inspect: undefined, fit: current().fit + 1 })
              } catch (e) {
                setError((e as Error).message)
              }
            }}
          >
            展开为独立单元
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  )
}

export function ExtensionPanel({ node }: { node: Step }) {
  const format = node.data.option
  const [text, setText] = useState(() =>
    sourceCode(JSON.stringify(node.data.extensions?.[format] ?? {}), format !== 'Sing-box'),
  )
  const [message, setMessage] = useState('')
  return (
    <details className="extensionPanel">
      <summary>输出模板 · 扩展字段</summary>
      <p>按输出格式编辑 YAML 或 JSON 全局字段。节点、规则、DNS 等由对应单元生成。请勿填写私密信息。</p>
      <textarea
        rows={7}
        aria-label="扩展字段源码"
        spellCheck={false}
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setMessage('')
        }}
      />
      <button
        className="action"
        onClick={() => {
          try {
            const fields = parseDocumentText(text || '{}')
            const extensions = { ...node.data.extensions, [format]: fields }
            extensionFields(extensions, format)
            current().edit(node.id, { extensions })
            setMessage('已应用扩展字段')
          } catch (e) {
            setMessage((e as Error).message)
          }
        }}
      >
        应用扩展字段
      </button>
      {message && <p role="status">{message}</p>}
    </details>
  )
}
