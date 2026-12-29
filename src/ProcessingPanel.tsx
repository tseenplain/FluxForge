import { useState } from 'react'
import { current } from './editor'
import { nodeNames, previewKeys } from './groups'
import type { Step } from './model'
import { defaultDns, levels, modes, type Processing } from './options'
import type { Result } from './simulate'

export function ProcessingPanel({ node, parent }: { node: Step; parent?: Result }) {
  const [search, setSearch] = useState('')
  const { kind, option, processing: p = {} } = node.data
  const change = (patch: Processing) => current().edit(node.id, { processing: { ...p, ...patch } })
  const toggle = (key: 'lan' | 'ipv6' | 'ignoreCase', text: string) => (
    <label className="settingCheck">
      <input type="checkbox" checked={!!p[key]} onChange={(e) => change({ [key]: e.target.checked })} />
      {text}
    </label>
  )
  const field = (key: 'prefix' | 'suffix' | 'pattern' | 'replace', label: string, hint: string) => (
    <label>
      {label}
      <input
        placeholder={hint}
        maxLength={256}
        value={p[key] ?? ''}
        onChange={(e) => change({ [key]: e.target.value })}
      />
    </label>
  )
  if (option === '停用') return null
  if (kind === 'basic')
    return (
      <>
        <label>
          混合端口
          <input
            type="number"
            min={1}
            max={65535}
            value={p.port === 0 ? '' : (p.port ?? 7890)}
            onChange={(e) => change({ port: Number(e.target.value) })}
          />
        </label>
        <label>
          运行模式
          <select value={p.mode ?? 'rule'} onChange={(e) => change({ mode: e.target.value })}>
            {modes.map((m, i) => (
              <option key={m} value={m}>
                {['规则', '全局 · Mihomo', '直连 · Mihomo'][i]}
              </option>
            ))}
          </select>
        </label>
        <label>
          日志级别
          <select value={p.level ?? 'info'} onChange={(e) => change({ level: e.target.value })}>
            {levels.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
        {toggle('lan', '允许局域网连接')}
        {toggle('ipv6', '全局 IPv6 · Mihomo')}
        <p>
          混合端口同时接收 HTTP 和 SOCKS 请求。{p.lan ? '开启后会监听所有 IPv4 接口。' : '默认仅本机连接。'}
        </p>
      </>
    )
  if (kind === 'dns')
    return (
      <>
        <label>
          DNS 服务器
          <textarea
            rows={5}
            maxLength={4096}
            value={p.servers ?? defaultDns}
            onChange={(e) => change({ servers: e.target.value })}
          />
        </label>
        {toggle('ipv6', '允许返回 IPv6 地址')}
        <label>
          增强模式 · Mihomo
          <select value={p.dnsMode ?? ''} onChange={(e) => change({ dnsMode: e.target.value })}>
            <option value="">客户端默认</option>
            <option>fake-ip</option>
            <option>redir-host</option>
          </select>
        </label>
        <label>
          分域策略 · Mihomo
          <textarea
            rows={3}
            maxLength={4096}
            value={p.policy ?? ''}
            placeholder="+.example.com 9.9.9.9"
            onChange={(e) => change({ policy: e.target.value })}
          />
        </label>
        <p>
          每行一个 IP 地址。Mihomo 还支持 https:// 和 tls:// 地址。在「DNS 预览」中切换输出可核对最终配置。
        </p>
      </>
    )
  const rows = parent?.after ?? []
  const groups = parent?.groups ?? []
  const keys = previewKeys(rows, parent?.sourceIds ?? [])
  const names = nodeNames(rows, groups, !!parent?.rules.length)
  const picked = new Set(p.selected ?? keys)
  const matches = names.flatMap((name, i) => (name.toLowerCase().includes(search.toLowerCase()) ? [i] : []))
  return (
    <div className="processing">
      {kind === 'chain' && option === '设置中转' && (
        <>
          <label>
            前置代理
            <select
              value={p.targetKey ? (rows[keys.indexOf(p.targetKey)]?.name ?? '') : (p.target ?? '')}
              onChange={(e) => {
                const target = e.target.value
                const index = rows.findIndex((row) => row.name === target)
                change({ target, targetKey: index < 0 || target === 'DIRECT' ? '' : keys[index] })
              }}
            >
              <option value="">请选择中转目标</option>
              <option value="DIRECT">DIRECT · 直连</option>
              {groups.length > 0 && (
                <optgroup label="代理组">
                  {groups.map((g) => (
                    <option key={g.id} value={g.origin ?? g.name}>
                      {g.name}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="节点">
                {rows.map((r, i) => (
                  <option key={i} value={r.name}>
                    {names[i]}
                  </option>
                ))}
              </optgroup>
            </select>
          </label>
          <p>{p.target ? '前置节点及前置组依赖的成员自动跳过。' : '未选目标时保留原中转设置。'}</p>
        </>
      )}
      {kind === 'condition' && (
        <label>
          判断字段
          <select value={p.field ?? 'name'} onChange={(e) => change({ field: e.target.value, pattern: '' })}>
            <option value="name">节点名称</option>
            <option value="region">地区</option>
            <option value="protocol">协议</option>
            <option value="server">服务器</option>
            <option value="count">整批 · 节点数达到</option>
          </select>
        </label>
      )}
      {field(
        'pattern',
        kind === 'condition' ? (p.field === 'count' ? '数量阈值' : '匹配正则') : '名称正则',
        p.field === 'count' ? '例如 5' : '留空匹配全部',
      )}
      {p.field !== 'count' && toggle('ignoreCase', '忽略大小写')}
      {kind === 'condition' && (
        <p>将同一来源连接到两个条件单元，分别保留匹配与不匹配的节点。数量条件针对整批输入。</p>
      )}
      {kind === 'rename' && (
        <>
          {field('replace', '替换为', '支持 $1 等捕获组，留空删除匹配内容')}
          <div className="affix">
            {field('prefix', '前缀', '例：香港 ')}
            {field('suffix', '后缀', '例：-{n}')}
          </div>
          <label>
            自定义变量
            <textarea
              rows={2}
              value={p.variables ?? ''}
              placeholder="brand=示例"
              maxLength={4096}
              onChange={(e) => change({ variables: e.target.value })}
            />
          </label>
          <p>
            替换、前后缀可用 {'{{brand}}、{{region}}、{{protocol}}、{{name}}、{{index}}'}。变量每行一项。
            {'{n}'} 从 01 连续编号。
          </p>
        </>
      )}
      {kind !== 'filter' && kind !== 'condition' && (
        <details className="processScope" open={p.selected !== undefined || undefined}>
          <summary>
            处理范围 ·{' '}
            {p.selected
              ? '已选 ' + keys.filter((k) => picked.has(k)).length + ' / ' + rows.length
              : '全部节点'}
          </summary>
          <input
            type="search"
            placeholder="搜索处理范围"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div>
            <button onClick={() => change({ selected: undefined })}>全部节点</button>
            <button onClick={() => change({ selected: matches.map((i) => keys[i]) })}>仅选匹配</button>
            <button onClick={() => change({ selected: [] })}>清空</button>
          </div>
          <section>
            {matches.map((i) => (
              <label key={keys[i]} className="settingCheck">
                <input
                  type="checkbox"
                  checked={picked.has(keys[i])}
                  onChange={(e) => {
                    if (e.target.checked) picked.add(keys[i])
                    else picked.delete(keys[i])
                    change({ selected: [...picked] })
                  }}
                />
                {names[i]}
              </label>
            ))}
          </section>
        </details>
      )}
    </div>
  )
}
