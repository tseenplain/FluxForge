import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { restoreProjects } from './runtime'
import {
  Background,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useReactFlow,
  useViewport,
  BackgroundVariant,
} from '@xyflow/react'
import {
  CircleHelp,
  CloudCheck,
  CloudOff,
  Hand,
  Maximize,
  Minus,
  Monitor,
  Moon,
  MousePointer2,
  Play,
  Plus,
  Redo2,
  Save,
  Sun,
  Undo2,
  Download,
  FileInput,
  ChevronDown,
  Workflow,
  BookOpen,
  Rss,
  Trash2,
  X,
  Pencil,
  Check,
  Map as MapIcon,
} from 'lucide-react'
import '@xyflow/react/dist/style.css'
import './style.css'
import { download, pause, run, useRuntime, switchWorkflow, manageProject, manualSave } from './runtime'
import { WorkflowImport } from './ImportDialog'
import { hasPendingImport } from './importRecovery'
import { catalog, type Kind, type Step, type ProjectTemplate } from './model'
import { current, dismiss, inspectNode, select, projectList, update, useEditor } from './editor'
import { Card, IconButton, Inspector, Library, Menu, openMenu, PreviewContext, Wire, StepList } from './parts'
import { Preview } from './Preview'
import { Publications } from './Publications'
import { TemplateHub } from './TemplateHub'
import './ecosystem.css'

const nodeTypes = { step: Card },
  edgeTypes = { wire: Wire }
const modes = ['跟随系统', '浅色', '深色']
const themeIcons = [Monitor, Sun, Moon]
const fitOptions = { padding: 0.16, maxZoom: 1 }
type ProjectAction = { action: 'create'; title: string } | { action: 'delete'; title: string; id: string }

const projectTemplates = [
  ['simple', '简单配置', '示例输入 → 节点去重 → Mihomo 输出'],
  ['advanced', '高级配置', '双输入去重、代理组、规则、DNS 和双格式输出'],
  ['empty', '空白工程', '从空画布开始，自行添加单元'],
] as const

function ProjectDialog({ request, close }: { request: ProjectAction; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState(request.title)
  const [template, setTemplate] = useState<ProjectTemplate>('simple')
  const [error, setError] = useState('')
  const creating = request.action === 'create'
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      className="workflowImport projectDialog"
      ref={dialog}
      aria-labelledby="project-heading"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const problem = manageProject(
            request.action,
            request.action === 'delete' ? request.id : name.trim(),
            template,
          )
          if (problem) setError(problem)
          else close()
        }}
      >
        <h2 id="project-heading">{creating ? '新建工程' : '删除工程'}</h2>
        {creating ? (
          <label>
            工程名称
            <input
              autoFocus
              maxLength={36}
              value={name}
              onFocus={(e) => e.target.select()}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        ) : (
          <p>
            确定删除「{request.title}
            」？此操作会清除该工程的画布、数据源和节点修改，无法撤销。已发布链接仍可在「订阅发布」中单独撤销。
            {projectList().length === 1 && '删除后将打开一个新的未命名工程。'}
          </p>
        )}
        {creating && (
          <fieldset className="templateChoices">
            <legend>起始配置</legend>
            {projectTemplates.map(([id, title, description]) => (
              <label key={id}>
                <input
                  type="radio"
                  name="template"
                  aria-label={title}
                  checked={template === id}
                  onChange={() => setTemplate(id)}
                />
                <span>
                  <strong>{title}</strong>
                  <small>{description}</small>
                </span>
              </label>
            ))}
            {template !== 'empty' && (
              <p>示例使用模拟节点，可直接查看处理结果。下载或发布前请换成真实输入。</p>
            )}
          </fieldset>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" autoFocus={!creating} className="action" onClick={close}>
            取消
          </button>
          <button
            className={'action ' + (creating ? 'publish' : 'confirmDelete')}
            disabled={creating && !name.trim()}
          >
            {creating ? '创建工程' : '确认删除'}
          </button>
        </footer>
      </form>
    </dialog>
  )
}

function readTheme() {
  try {
    return Math.max(0, modes.indexOf(localStorage.getItem('ff-theme') ?? ''))
  } catch {
    return 0
  }
}
function App() {
  const s = useEditor()
  const flow = useReactFlow<Step>()
  const { zoom } = useViewport()
  const [theme, setTheme] = useState(readTheme)
  const [popup, setPopup] = useState(() => (hasPendingImport() ? 'import' : ''))
  const [pan, setPan] = useState(false)
  const [list, setList] = useState(() => matchMedia('(max-width:720px)').matches)
  useEffect(() => {
    const media = matchMedia('(max-width:720px)')
    function sync() {
      setList(media.matches)
    }
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [])
  const [map, setMap] = useState(true)
  const { running, results, paused, storageFailed } = useRuntime()
  const [editing, setEditing] = useState(false)
  const [projectAction, setProjectAction] = useState<ProjectAction>()

  const focus = s.nodes.find((n) => n.id === s.inspect)
  const Theme = themeIcons[theme]
  function fit() {
    flow.fitView({ ...fitOptions, duration: 220 })
  }
  useEffect(() => {
    if (!s.fit) return
    const id = window.setTimeout(() => flow.fitView({ ...fitOptions, duration: 220 }), 70)
    return () => clearTimeout(id)
  }, [s.fit, flow])
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    const sync = () =>
      (document.documentElement.dataset.theme = theme === 2 || (!theme && media.matches) ? 'dark' : 'light')
    sync()
    media.addEventListener('change', sync)
    try {
      localStorage.setItem('ff-theme', modes[theme])
    } catch {
      current().show('主题仅本次生效')
    }
    return () => media.removeEventListener('change', sync)
  }, [theme])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        dismiss()
        setPopup('')
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        manualSave()
        return
      }
      if ((e.target as HTMLElement).closest('input,textarea,select,[contenteditable]')) return
      const editor = current(),
        k = e.key.toLowerCase()
      if (e.ctrlKey || e.metaKey) {
        if (!['c', 'v', 'z', 'y', 'a'].includes(k)) return
        e.preventDefault()
        if (k === 'a') update({ nodes: editor.nodes.map((n) => ({ ...n, selected: true })) })
        if (k === 'c') editor.copy()
        if (k === 'v') editor.paste()
        if (k === 'y' || k === 'z') editor.history(k === 'y' || e.shiftKey ? 'redo' : 'undo')
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        editor.remove()
      } else if (k === 'v') setPan(false)
      else if (k === 'h') setPan(true)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  function saveFile() {
    const output = s.nodes.filter((n) => n.data.kind === 'output')
    const active = output.find((n) => n.id === s.inspect) ?? output.find((n) => n.selected)
    if (!active && output.length !== 1) return s.show('请先选择一个输出节点')
    const id = (active ?? output[0]).id
    if (results.get(id)?.sample) {
      const input = s.nodes.find((n) => n.data.kind === 'input' && n.data.option.startsWith('示例'))
      if (input) {
        select(input.id)
        inspectNode(input.id)
      }
    }
    download(id)
  }
  return (
    <PreviewContext.Provider value={{ results, running }}>
      <main
        onPointerDown={(e) => {
          const t = e.target as HTMLElement
          if (!t.closest('.menu') && s.menu) update({ menu: undefined })
          if (!t.closest('.themes,.projects,.workflowImport')) setPopup('')
        }}
      >
        <header>
          <div className="brand">
            <img src="/forge.svg" alt="" />
            <span>FluxForge</span>
          </div>
          <i />
          <Workflow className="workIcon" />
          {editing ? (
            <input
              className="titleInput"
              autoFocus
              maxLength={36}
              defaultValue={s.title}
              onFocus={(e) => e.target.select()}
              onBlur={(e) => {
                update({ title: e.target.value.trim() || s.title })
                setEditing(false)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
                if (e.key === 'Escape') setEditing(false)
              }}
            />
          ) : (
            <button className="title" onClick={() => setEditing(true)} title="重命名工作流">
              <b>{s.title}</b>
              <Pencil size={13} />
            </button>
          )}
          <div className="projects">
            <IconButton tip="切换工作流" onClick={() => setPopup(popup === 'projects' ? '' : 'projects')}>
              <ChevronDown />
            </IconButton>
            {popup === 'projects' && (
              <div className="panel projectMenu">
                <button
                  className="newProject"
                  onClick={() => {
                    const names = new Set(projectList().map((p) => p.title))
                    let title = '未命名工程'
                    let index = 2
                    while (names.has(title)) title = '未命名工程 ' + index++
                    setProjectAction({ action: 'create', title })
                    setPopup('')
                  }}
                >
                  <Plus />
                  新建工程
                </button>
                {projectList().map((p) => (
                  <div className="projectRow" key={p.id}>
                    <button
                      aria-pressed={s.workspace === p.id}
                      onClick={() => {
                        setPopup('')
                        switchWorkflow(p.id)
                      }}
                    >
                      <Workflow />
                      <span>{p.title}</span>
                      {s.workspace === p.id && <Check />}
                    </button>
                    <button
                      className="deleteProject"
                      title={'删除工程 ' + p.title}
                      aria-label={'删除工程 ' + p.title}
                      onClick={() => {
                        setProjectAction({ action: 'delete', ...p })
                        setPopup('')
                      }}
                    >
                      <Trash2 />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="historyTools" aria-label="工作流历史与保存">
            <IconButton tip="撤销 (Ctrl Z)" disabled={!s.undo.length} onClick={() => s.history('undo')}>
              <Undo2 />
            </IconButton>
            <IconButton tip="重做 (Ctrl Y)" disabled={!s.redo.length} onClick={() => s.history('redo')}>
              <Redo2 />
            </IconButton>
            <IconButton tip="手动保存 (Ctrl S)" onClick={manualSave}>
              <Save />
            </IconButton>
          </div>
          <span className="saved">
            {s.saved ? <CloudCheck /> : <CloudOff />}
            {storageFailed ? '数据源保存失败' : s.saved ? '已保存到本地' : '本地保存失败'}
          </span>
          <span className="flex" />
          <button
            className="action importFlow"
            title="模板与规则"
            aria-label="模板与规则"
            onClick={() => setPopup('hub')}
          >
            <BookOpen />
            <span>模板与规则</span>
          </button>
          <button
            className="action importFlow"
            aria-label="导入工作流"
            title="导入工作流"
            disabled={running}
            onClick={() => {
              dismiss()
              setPopup('import')
            }}
          >
            <FileInput />
            <span>导入工作流</span>
          </button>
          <div className="themes">
            <IconButton tip={'切换主题 · ' + modes[theme]} onClick={() => setPopup(popup ? '' : 'theme')}>
              <Theme />
            </IconButton>
            {popup === 'theme' && (
              <div className="panel themeMenu">
                {modes.map((m, i) => {
                  const Mode = themeIcons[i]
                  return (
                    <button
                      key={m}
                      onClick={() => {
                        setTheme(i)
                        setPopup('')
                      }}
                    >
                      <Mode />
                      {m}
                      {i === theme && <Check />}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
          <IconButton cls="help" tip="编辑器帮助" onClick={() => setPopup('help')}>
            <CircleHelp />
          </IconButton>
          <i />
          <button className="autoMode" title="切换自动重算" onClick={pause}>
            {paused ? '手动重算' : '自动重算'}
          </button>
          <button className="action run" title="运行当前工作流" disabled={running} onClick={run}>
            <Play size={16} />
            {running ? '运行中' : '运行'}
          </button>
          <button
            className="action importFlow"
            title="订阅发布"
            aria-label="订阅发布"
            onClick={() => setPopup('subscriptions')}
          >
            <Rss />
            <span>订阅发布</span>
          </button>
          <button className="action publish" title="下载输出节点配置" onClick={saveFile}>
            <Download size={16} />
            下载
          </button>
        </header>
        <div
          className={'stage ' + (list ? 'listMode' : '')}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            const kind = e.dataTransfer.getData('application/fluxforge')
            if (Object.hasOwn(catalog, kind))
              s.add(
                kind as Kind,
                flow.screenToFlowPosition({ x: e.clientX - 90 * zoom, y: e.clientY - 35 * zoom }),
              )
          }}
        >
          <ReactFlow<Step>
            key={s.workspace}
            nodes={s.nodes}
            edges={s.edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={s.changeNodes}
            onEdgesChange={s.changeEdges}
            onNodeDragStart={s.checkpoint}
            onSelectionDragStart={s.checkpoint}
            onConnect={(c) => s.connect(c.source, c.target, c.sourceHandle, c.targetHandle)}
            onNodeClick={(e, n) => {
              if (!e.ctrlKey && !e.metaKey && !e.shiftKey) {
                inspectNode(n.id)
              }
            }}
            onPaneClick={dismiss}
            onPaneContextMenu={(e) => openMenu(e)}
            onNodeContextMenu={(e, n) => openMenu(e, n.id)}
            onSelectionContextMenu={(e, nodes) => openMenu(e, nodes[0]?.id)}
            onEdgeContextMenu={(e, edge) => {
              select('')
              update({ edges: s.edges.map((a) => ({ ...a, selected: a.id === edge.id })) })
              openMenu(e)
            }}
            onMoveEnd={(_, viewport) => update({ viewport })}
            defaultViewport={s.viewport}
            fitView={!s.viewport}
            fitViewOptions={fitOptions}
            minZoom={0.18}
            maxZoom={2}
            selectionOnDrag={!pan}
            selectionMode={SelectionMode.Partial}
            panOnDrag={pan ? true : [1, 2]}
            nodesDraggable={!pan}
            multiSelectionKeyCode={['Control', 'Meta', 'Shift']}
            deleteKeyCode={null}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={22} size={1.25} color="var(--dot)" />
            {map && !focus && (
              <MiniMap
                pannable
                zoomable
                nodeColor={(n) => catalog[(n as Step).data.kind].color}
                nodeBorderRadius={9}
                maskColor="var(--mask)"
                bgColor="var(--surface)"
              />
            )}
          </ReactFlow>
          {list && <StepList />}
          <button
            className="panel switchView"
            onClick={() => {
              dismiss()
              setList(!list)
            }}
          >
            <Workflow />
            {list ? '画布' : '步骤'}
          </button>
          <div className="panel rail">
            <IconButton
              cls="add"
              tip="添加单元"
              onClick={() => {
                dismiss()
                update({ library: !s.library })
              }}
            >
              <Plus size={22} />
            </IconButton>
            <i />
            <IconButton tip="选择 (V)" active={!pan} onClick={() => setPan(false)}>
              <MousePointer2 />
            </IconButton>
            <IconButton tip="平移 (H)" active={pan} onClick={() => setPan(true)}>
              <Hand />
            </IconButton>
          </div>
          <div className="panel zoom">
            <IconButton tip="缩小" onClick={() => flow.zoomOut()}>
              <Minus />
            </IconButton>
            <button title="恢复 100%" onClick={() => flow.zoomTo(1)}>
              {Math.round(zoom * 100)}%
            </button>
            <IconButton tip="放大" onClick={() => flow.zoomIn()}>
              <Plus />
            </IconButton>
            <i />
            <IconButton tip="适应画布" onClick={fit}>
              <Maximize />
            </IconButton>
            <IconButton tip="切换小地图" onClick={() => setMap(!map)}>
              <MapIcon />
            </IconButton>
          </div>
          {!s.nodes.length && (
            <button className="empty action" onClick={() => update({ library: true })}>
              <Plus />
              添加第一个节点
            </button>
          )}
          {s.library && <Library />}
          {focus && <Inspector node={focus} key={focus.id} />}
        </div>
        <Preview key={s.workspace} />
        {popup === 'import' && <WorkflowImport close={() => setPopup('')} />}
        {popup === 'hub' && <TemplateHub close={() => setPopup('')} />}
        {popup === 'subscriptions' && <Publications close={() => setPopup('')} />}
        {projectAction && <ProjectDialog request={projectAction} close={() => setProjectAction(undefined)} />}
        <Menu />
        {s.toast && (
          <div role="status" className="toast">
            {s.toast}
          </div>
        )}
        {popup === 'help' && (
          <div className="veil">
            <section className="panel dialog" role="dialog">
              <h3>
                画布快捷键
                <IconButton tip="关闭" onClick={() => setPopup('')}>
                  <X />
                </IconButton>
              </h3>
              <p>拖动端口连接节点，点击连线中间的加号插入处理单元。右键可断开连线。</p>
              <p>
                节点左进右出。代理组列表还可上下承接，连接后连续编号。点击「添加代理组列表」自动承接；拖动组行可重排。
              </p>
              <p>V 选择 · H 平移 · 滚轮缩放 · Shift 多选</p>
              <p>在格式输出前添加「规则」，可按域名和 IP 网段分流。在规则预览中输入地址即可模拟匹配。</p>
              <p>Ctrl + C / V 复制粘贴 · Ctrl + Z / Y 撤销重做</p>
              <p>Delete 删除 · Esc 关闭面板</p>
              <p>
                V0.4 支持模板、规则库、子工作流及文本、文件与 HTTP / HTTPS
                订阅导入。点击输入切换来源，点击输出选择下载格式。工程及真实输入保存在当前浏览器，删除工程会清除对应数据。
              </p>
            </section>
          </div>
        )}
      </main>
    </PreviewContext.Provider>
  )
}
void restoreProjects().then(() =>
  createRoot(document.getElementById('root')!).render(
    <ReactFlowProvider>
      <App />
    </ReactFlowProvider>,
  ),
)
