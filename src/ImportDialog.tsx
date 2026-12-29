import { groupItems, stepName } from './groupLayout'
import { useEffect, useRef, useState } from 'react'
import { Check, FileText, FileUp, Link2, LoaderCircle, Network, X } from 'lucide-react'
import { Invalid } from './codec'
import { identify, type Plan } from './workflowImport'
import { importWorkflow, readInput } from './runtime'
import { projectList } from './editor'
import { ImportRecovery, takePendingImport } from './importRecovery'
import './workflow.css'

const choices = [
  ['订阅链接', Link2],
  ['本地文件', FileUp],
  ['配置输入', FileText],
] as const
export function WorkflowImport({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const abort = useRef<AbortController | null>(null)
  const [mode, setMode] = useState(0)
  const [url, setUrl] = useState('')
  const [body, setBody] = useState('')
  const [file, setFile] = useState<File>()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ plan: Plan; text: string; sourceMode: string; raw: string }>()
  useEffect(() => {
    const el = dialog.current!
    const saved = takePendingImport()
    if (saved) {
      setUrl(saved.url)
      setBody(saved.body)
      setMode(saved.mode)
    }
    el.showModal()
    return () => {
      abort.current?.abort()
      el.close()
    }
  }, [])
  const invalidate = () => {
    abort.current?.abort()
    setBusy(false)
    setResult(undefined)
    setError('')
  }
  const pick = (f?: File) => {
    invalidate()
    setFile(f)
  }
  const input = mode === 0 ? url : mode === 2 ? body : ''
  const ready = mode === 1 ? !!file : !!input.trim()
  const remote = mode === 0 || (mode === 2 && /^https?:\/\/\S+$/i.test(body.trim()))
  async function recognize() {
    invalidate()
    const controller = new AbortController()
    abort.current = controller
    setBusy(true)
    try {
      const sourceMode = remote ? '订阅链接' : '节点文本'
      const raw = remote ? input.trim() : input
      const text = await readInput(sourceMode, raw, mode === 1 ? file : undefined, controller.signal)
      if (controller.signal.aborted) return
      const plan = identify(text, sourceMode, raw)
      const title =
        (plan.source
          ? mode === 1
            ? file!.name.replace(/\.[^.]+$/, '')
            : remote
              ? '订阅工作流'
              : '配置工作流'
          : plan.draft.title
        ).trim() || '导入工作流'
      const used = projectList().map((p) => p.title)
      let next = title.slice(0, 32) || '导入工作流',
        n = 2
      while (used.includes(next)) next = title.slice(0, 30) + ' ' + n++
      setName(next)
      setResult({ plan, text, sourceMode, raw })
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof Invalid ? e.message : '读取失败，请检查文件、订阅地址或导入服务')
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  const plan = result?.plan
  const groups = plan?.draft.nodes.flatMap((n) => groupItems(n.data)) ?? []
  const rules = plan?.draft.nodes.flatMap((n) => n.data.rules ?? []) ?? []
  const counts = new Map<string, number>()
  for (const rule of rules) counts.set(rule.type, (counts.get(rule.type) ?? 0) + 1)
  const confirm = () => {
    if (!result || !name.trim() || result.plan.skipped) return
    const next = { ...result.plan, draft: { ...result.plan.draft, title: name.trim() } }
    if (!importWorkflow(next, result.text)) return setError('请等待正在读取的来源完成后再创建')
    close()
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby="import-title"
      className="workflowImport importWorkflowDialog"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {import.meta.hot && <ImportRecovery mode={mode} url={url} body={body} />}
      <div className="importHeading">
        <h2 id="import-title">导入工作流</h2>
        <button className="icon" aria-label="关闭导入" onClick={close}>
          <X />
        </button>
      </div>
      <div className="importContent">
        <p>识别节点、代理组和分流规则，创建独立画布。当前工作流会保留。</p>
        <div className="importModes">
          {choices.map(([label, Icon], i) => (
            <button
              key={label}
              aria-pressed={mode === i}
              onClick={() => {
                invalidate()
                setMode(i)
              }}
            >
              <Icon />
              {label}
            </button>
          ))}
        </div>
        {mode === 0 ? (
          <label>
            订阅地址
            <input
              type="url"
              placeholder="http://… 或 https://…"
              value={url}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => {
                invalidate()
                setUrl(e.target.value)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && ready && !busy) void recognize()
              }}
            />
          </label>
        ) : mode === 1 ? (
          <label
            className="dropFile"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              pick(e.dataTransfer.files[0])
            }}
          >
            <FileUp />
            <b>{file?.name || '选择文件或拖放到这里'}</b>
            <small>YAML、JSON、TXT 或 Base64 · 最大 1 MiB</small>
            <input aria-label="工作流文件" type="file" onChange={(e) => pick(e.target.files?.[0])} />
          </label>
        ) : (
          <label>
            配置内容
            <textarea
              value={body}
              onChange={(e) => {
                invalidate()
                setBody(e.target.value)
              }}
              spellCheck={false}
              placeholder="粘贴 Clash / Mihomo、sing-box、FluxForge JSON、节点链接或 Base64 内容"
            />
          </label>
        )}
        <p>
          {remote ? '订阅地址明文显示，由本机服务读取。' : '文件与配置在浏览器内识别。'}
          节点凭证不会写入画布草稿。
        </p>
        {plan && result && (
          <>
            <section className="importSummary">
              <strong>
                <Network />
                {plan.format}
              </strong>
              <div>
                {plan.source && plan.count + ' 条节点 · '}
                {plan.skipped
                  ? '代理组待处理'
                  : groups.length +
                    ' 个代理组 · ' +
                    rules.length +
                    ' 条规则 · ' +
                    plan.draft.nodes.length +
                    ' 个步骤'}
              </div>
              {!plan.skipped && (
                <div className="importSteps">
                  {plan.draft.nodes.map((n) => (
                    <span key={n.id}>{stepName(n.data)}</span>
                  ))}
                </div>
              )}
              {plan.hasDns && !plan.skipped && (
                <>
                  <label className="keepDns">
                    <input
                      type="checkbox"
                      checked={!!plan.source?.importedDns}
                      onChange={(e) => {
                        try {
                          setResult({
                            ...result,
                            plan: identify(
                              result.text,
                              result.sourceMode,
                              result.raw,
                              false,
                              e.target.checked,
                            ),
                          })
                          setError('')
                        } catch (error) {
                          setError(error instanceof Invalid ? error.message : '无法读取 DNS 配置')
                        }
                      }}
                    />
                    保留原配置的 DNS 设置
                  </label>
                  <p>
                    {plan.source?.importedDns
                      ? '已连接 DNS 配置单元。点击卡片可查看、改用自定义或停用。跳过本地监听，跨格式限制见「输出文件」。'
                      : '默认忽略来源中的 DNS 设置。'}
                  </p>
                </>
              )}
              {(!!rules.length || !!plan.ruleReport?.skipped) && (
                <details className="importRules" open={!!plan.ruleReport?.skipped}>
                  <summary>
                    规则明细 · 已识别 {rules.length} 条
                    {!!plan.ruleReport?.providers && ' · ' + plan.ruleReport.providers + ' 个规则集'}
                    {!!plan.ruleReport?.skipped && ' · 未导入 ' + plan.ruleReport.skipped + ' 条'}
                  </summary>
                  <div className="importSteps">
                    {[...counts].map(([type, count]) => (
                      <span key={type}>
                        {type} × {count}
                      </span>
                    ))}
                  </div>
                  {plan.ruleReport?.reasons.map((reason, i) => (
                    <p key={i}>{reason}</p>
                  ))}
                </details>
              )}
              {plan.notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
              {plan.skipped && (
                <>
                  <p role="alert">{plan.skipped}</p>
                  <button
                    className="action"
                    onClick={() => {
                      try {
                        setResult({
                          ...result,
                          plan: identify(result.text, result.sourceMode, result.raw, true),
                        })
                      } catch {
                        setError('无法提取节点，请检查配置')
                      }
                    }}
                  >
                    仅使用节点
                  </button>
                </>
              )}
            </section>
            <label>
              工作流名称
              <input maxLength={36} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
      <footer>
        <button onClick={close} className="action">
          取消
        </button>
        {plan ? (
          <button className="action publish" onClick={confirm} disabled={!name.trim() || !!plan.skipped}>
            <Check />
            创建工作流
          </button>
        ) : (
          <button className="action publish" onClick={recognize} disabled={!ready || busy}>
            {busy && <LoaderCircle className="spin" />}
            {busy ? '识别中…' : '识别配置'}
          </button>
        )}
      </footer>
    </dialog>
  )
}
