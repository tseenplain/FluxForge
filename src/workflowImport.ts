import { formats, Invalid, limit, parseSource, type SourceInfo } from './codec.ts'
import { captureDns } from './importedDns.ts'
import { attachImportedDns, link, restore, step, type Draft } from './model.ts'
import { fromDefinition, type Definition, type Group, type Strategy } from './groups.ts'
import { project, simulate, registerGroups, type Source } from './simulate.ts'
import { groupPatch, listOffset } from './groupLayout.ts'
import { importRules, type Rule, type RuleReport } from './rules.ts'

const types = new Map<string, Strategy>([
  ['select', '手动选择'],
  ['selector', '手动选择'],
  ['url-test', '自动测速'],
  ['urltest', '自动测速'],
  ['fallback', '故障转移'],
  ['load-balance', '负载均衡'],
])
function invalid(message: string): never {
  throw new Invalid(message)
}

function definitions(info: SourceInfo, names: string[], notes: Set<string>) {
  const sing = info.format === formats[1]
  const known = new Set(names)
  if (known.size !== names.length && info.groups.length)
    invalid('存在同名节点，无法确定代理组引用，请先区分节点名称')
  if (info.groups.length > 100) invalid('一次最多识别 100 个代理组')
  const byName = new Map<string, Definition>()
  info.groups.forEach((v, i) => {
    const problem = (msg: string): never => invalid('第 ' + (i + 1) + ' 个代理组 · ' + msg)
    if (!v || typeof v !== 'object') return problem('需要配置对象')
    const d = v as Record<string, unknown>
    const name = sing ? d.tag : d.name
    if (typeof name !== 'string' || !name.trim() || name.length > 128 || /[\x00-\x1f]/.test(name))
      return problem('名称无效')
    if (byName.has(name) || known.has(name) || info.direct.includes(name)) return problem('存在同名引用')
    const strategy = types.get(String(d.type))
    if (!strategy) return problem('暂不支持该策略')
    const raw = sing ? d.outbounds : d.proxies
    if (
      d.use ||
      d.filter ||
      d['exclude-filter'] ||
      d['include-all-providers'] ||
      d['exclude-type'] ||
      d['include-all']
    )
      return problem('动态来源或过滤器无法还原，可改为仅导入节点')
    if (raw !== undefined && (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string')))
      return problem('成员列表无效')
    const list: string[] = Array.isArray(raw) ? [...raw] : []
    if (d['include-all-proxies'] === true) list.push(...names)
    if (typeof d.default === 'string' && list.includes(d.default)) list.unshift(d.default)
    const refs = [...new Set(list.map((s) => (sing && info.direct.includes(s) ? 'DIRECT' : s)))]
    if (!refs.length) return problem('缺少可识别成员')
    let interval = 300
    if (d.interval !== undefined) {
      const m = /^(\d+)([smh]?)$/.exec(String(d.interval))
      if (!m) return problem('检测间隔无效')
      interval = Number(m[1]) * (m[2] === 'm' ? 60 : m[2] === 'h' ? 3600 : 1)
      if (interval < 1 || interval > 86400) return problem('检测间隔需为 1 至 86400 秒')
    }
    const url = typeof d.url === 'string' ? d.url : undefined
    const tolerance = d.tolerance
    if (
      tolerance !== undefined &&
      (typeof tolerance !== 'number' ||
        !Number.isSafeInteger(tolerance) ||
        tolerance < 0 ||
        tolerance > 65535)
    )
      return problem('测速容差应为 0 至 65535 毫秒的整数')
    if (url && !/^https?:\/\/[^\s]+$/i.test(url)) return problem('检测地址无效')
    if (url && strategy !== '手动选择')
      notes.add('自动检测沿用来源指定的网址，请确认来源可信后再将配置用于客户端')
    if (
      Object.keys(d).some(
        (k) =>
          ![
            'type',
            'name',
            'tag',
            'proxies',
            'outbounds',
            'interval',
            'tolerance',
            'url',
            'default',
            'include-all-proxies',
          ].includes(k),
      )
    )
      notes.add('代理组仅保留名称、策略、成员、检测地址和间隔')
    byName.set(name, { name, strategy, interval, refs, url, tolerance, sourceOrder: i })
  })
  const sorted: Definition[] = []
  const visiting = new Set<string>(),
    done = new Set<string>()
  function visit(g: Definition) {
    if (done.has(g.name)) return
    if (visiting.has(g.name)) invalid('代理组存在循环引用，请检查组成员')
    visiting.add(g.name)
    for (const ref of g.refs) {
      const child = byName.get(ref)
      if (child) visit(child)
      else if (!known.has(ref) && !['DIRECT', 'REJECT'].includes(ref))
        invalid('代理组「' + g.name + '」引用了不存在的节点或代理组')
    }
    visiting.delete(g.name)
    done.add(g.name)
    sorted.push(g)
  }
  byName.forEach(visit)
  return sorted
}

// 普通输入只携带转发所需的组及其依赖，避免导出时出现悬空的中转引用。
export function nodeSource(text: string, mode: string, raw: string): Source {
  let info!: SourceInfo
  const profiles = parseSource(text, undefined, (meta) => {
    info = meta
  })
  const source: Source = {
    mode,
    raw,
    rows: profiles.map(project),
    sourceGroups: info.groups.length,
    providers: info.providers,
  }
  if (!info.groups.length || !profiles.some((p) => p.dialer)) return source
  const names = profiles.map((p) => p.name)
  const indexes = new Map(names.map((name, i) => [name, i]))
  const needed = new Set(profiles.flatMap((p) => (p.dialer ? [p.dialer] : [])))
  if ([...needed].every((target) => target === 'DIRECT' || indexes.has(target))) return source
  const defs = definitions(info, names, new Set())
  for (const def of [...defs].reverse()) {
    if (needed.has(def.name)) def.refs.forEach((ref) => needed.add(ref))
  }
  const groups: Group[] = []
  for (const def of defs) {
    if (!needed.has(def.name)) continue
    const { name, strategy, interval } = def
    groups.push(
      fromDefinition(
        { id: name, name, strategy, interval, members: [], children: [], origin: name, sourceOnly: true },
        def,
        indexes,
        groups,
      ),
    )
  }
  source.requiredGroups = groups
  return source
}

export type Plan = {
  hasDns?: boolean
  ruleReport?: RuleReport
  draft: Draft
  source?: Source
  format: string
  count: number
  notes: string[]
  skipped?: string
}
export function identify(text: string, mode: string, raw: string, nodesOnly = false, keepDns = false): Plan {
  if (new TextEncoder().encode(text).length > limit) invalid('超过 1 MiB 大小限制')
  if (text.trimStart().startsWith('{')) {
    let obj
    try {
      obj = JSON.parse(text)
    } catch {
      /* regular parser supplies the error */
    }
    if (Array.isArray(obj?.nodes) && Array.isArray(obj?.edges)) {
      try {
        if (!obj.nodes.length || obj.nodes.length > 200 || obj.edges.length > 500) throw Error()
        const draft = restore(text)
        simulate(draft)
        return {
          draft,
          format: 'FluxForge JSON',
          count: 0,
          notes: ['草稿只恢复画布结构，真实输入需单独填写。'],
        }
      } catch {
        invalid('工作流结构无效，请检查节点、选项和连线')
      }
    }
  }
  let info!: SourceInfo
  const profiles = parseSource(text, undefined, (meta) => {
    info = meta
  })
  const notes = new Set<string>()
  if (info.extra) notes.add('监听地址、端口、控制接口等其他全局配置不会导入')
  if (profiles.some((p) => p.skipCertVerify)) notes.add('部分节点配置会跳过 TLS 证书验证')
  let defs: Definition[] = []
  let skipped: string | undefined
  if (!nodesOnly) {
    try {
      defs = definitions(
        info,
        profiles.map((p) => p.name),
        notes,
      )
    } catch (e) {
      if (!(e instanceof Invalid)) throw e
      skipped = e.message
    }
  }
  if (nodesOnly && info.groups.length) notes.add('将忽略来源中的 ' + info.groups.length + ' 个代理组')
  const source: Source = {
    mode,
    raw,
    rows: profiles.map(project),
    sourceGroups: info.groups.length,
    providers: info.providers,
  }
  registerGroups(source.rows!, defs)
  const dns =
    !nodesOnly &&
    captureDns(
      info.dns,
      info.format === formats[1],
      [...profiles.map((p) => p.name), ...defs.map((g) => g.name)],
      info.direct.includes('DIRECT'),
    )
  if (dns && keepDns) {
    source.importedDns = dns
    dns.omitted.forEach((note) => notes.add(note))
  } else if (!dns && info.dns !== undefined)
    notes.add('已跳过 DNS · ' + (nodesOnly ? '仅使用节点' : '配置不是对象'))
  const target = info.format === formats[1] ? formats[1] : formats[0]
  const input = step('input', 'input', { x: 0, y: 0 })
  input.data.option = mode
  const nodes = [input]
  let rules: Rule[] = []
  let ruleReport: RuleReport | undefined
  if (info.routing !== undefined && !nodesOnly && !skipped) {
    const parsed = importRules(
      info.routing,
      target === formats[1],
      [...profiles.map((p) => p.name), ...defs.map((g) => g.name)],
      info.providers,
    )
    rules = parsed.rules
    ruleReport = parsed.report
    if (ruleReport.skipped) notes.add('有 ' + ruleReport.skipped + ' 条来源规则未导入，请核对分流结果。')
    if (ruleReport.extra) notes.add('未导入 sing-box 的其他路由选项。')
  }
  const pos = () => ({ x: (nodes.length % 4) * 350, y: Math.floor(nodes.length / 4) * 290 })
  if (!defs.length && !rules.length) nodes.push(step('dedupe', 'dedupe', pos()))
  if (defs.length) {
    const node = step('group', 'group-0', { ...pos(), y: -listOffset(defs.length) })
    node.data.listName = '代理组列表'
    Object.assign(
      node.data,
      groupPatch(
        defs.map((g) => ({
          name: g.name,
          option: g.strategy,
          group: { ...node.data.group!, scope: '来源成员', origin: g.name, interval: g.interval },
        })),
      ),
    )
    nodes.push(node)
  }
  if (rules.length) {
    const unit = step('rule', 'rule', pos())
    unit.data.rules = rules
    nodes.push(unit)
    notes.add('分流规则按原顺序保存在本机画布中。')
  }
  const output = step('output', 'output', pos())
  output.data.option = target
  nodes.push(output)
  const edges = nodes.slice(1).map((n, i) => link(nodes[i].id, n.id))
  const base = { nodes, edges, title: '导入工作流' }
  const draft = source.importedDns ? attachImportedDns(base,input.id) : base
  const results = simulate(draft, new Map([['input', source]]))
  const reason = draft.nodes.map((n) => results.get(n.id)!.issue).find(Boolean)
  if (reason && !skipped) {
    if (defs.length && !reason.startsWith('dns.')) skipped = reason
    else notes.add(reason)
  }
  return {
    draft,
    hasDns: !!dns,
    source,
    format: (info.base64 ? 'Base64 · ' : '') + info.format,
    count: profiles.length,
    notes: [...notes],
    ruleReport,
    skipped,
  }
}
