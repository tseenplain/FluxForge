import assert from 'node:assert/strict'
import test from 'node:test'
import { parse } from 'yaml'
import { identify } from '../src/workflowImport.ts'
import { exportFile, simulate, previewDns } from '../src/simulate.ts'
import { formats } from '../src/codec.ts'
import { attachImportedDns, restore, step, link } from '../src/model.ts'
import { render } from '../server/render.mjs'

const mihomo = `mixed-port: 7890
external-controller: 127.0.0.1:9090
dns:
  enable: true
  listen: 127.0.0.1:5353
  ipv6: false
  enhanced-mode: fake-ip
  nameserver: ['https://secret.test/dns-query#Relay&h3=true']
  fallback: ['tls://1.1.1.1#eth0']
  nameserver-policy:
    '+.test': ['https://example.test/dns-query#HK%201']
proxies:
  - { name: HK 1, type: http, server: a.test, port: 8080 }
  - { name: JP, type: http, server: b.test, port: 8081 }
proxy-groups:
  - { name: Relay, type: select, proxies: [HK 1, JP] }`
const sing = {
  inbounds: [{ type: 'mixed', listen_port: 1090 }],
  experimental: { clash_api: { external_controller: '127.0.0.1:9090' } },
  dns: {
    servers: [
      { tag: 'local', type: 'udp', server: '1.1.1.1', server_port: 5353 },
      {
        type: 'https',
        tag: 'secure',
        server: 'private.example.com',
        detour: 'Relay',
        domain_resolver: { server: 'local' },
      },
    ],
    rules: [{ domain_suffix: ['test'], server: 'secure' }],
    final: 'local',
    strategy: 'prefer_ipv4',
  },
  outbounds: [
    { type: 'http', tag: 'HK', server: 'a.test', server_port: 8080 },
    { type: 'http', tag: 'JP', server: 'b.test', server_port: 8081 },
    { type: 'selector', tag: 'Relay', outbounds: ['HK', 'JP'] },
  ],
}
function plan(text, keep = true) {
  return identify(text, '节点文本', text, false, keep)
}
function result(p, format) {
  const draft = restore(JSON.stringify(p.draft))
  if (format) draft.nodes.find((n) => n.id === 'output').data.option = format
  return simulate(draft, new Map([['input', p.source]])).get('output')
}
test('DNS 默认不导入，勾选后同格式保留，监听与控制接口跳过，草稿无原文', () => {
  for (const [i, text] of [mihomo, JSON.stringify(sing)].entries()) {
    const off = identify(text, '节点文本', text)
    assert.ok(off.hasDns)
    assert.equal(parse(exportFile(result(off), formats[i])).dns, undefined)
    const on = plan(text)
    const r = result(on)
    const doc = parse(exportFile(r, formats[i]))
    const expected = parse(text).dns
    delete expected.listen
    assert.deepEqual(doc.dns, expected)
    assert.deepEqual(previewDns(r, formats[i]).config, doc.dns)
    assert.equal(previewDns(result(off), formats[i]).config, undefined)
    for (const field of ['mixed-port', 'external-controller', 'experimental', 'inbounds'])
      assert.equal(doc[field], undefined)
    assert.doesNotMatch(JSON.stringify([r, on.draft]), /secret.test|private.example/)
  }
})
test('选中保留才生成 DNS 卡片，停用、替换和重新启用即时改变导出', () => {
  for (const [i, text] of [mihomo, JSON.stringify(sing)].entries()) {
    assert.ok(!plan(text, false).draft.nodes.some((n) => n.data.kind === 'dns'))
    const p = plan(text)
    const card = p.draft.nodes.find((n) => n.data.kind === 'dns')
    const read = () => parse(exportFile(result(p), formats[i])).dns
    const original = read()
    assert.equal(card.data.option, '沿用原配置')
    assert.ok(p.draft.edges.some((e) => e.source === 'input' && e.target === card.id))
    card.data.option = '停用'
    assert.equal(read(), undefined)
    card.data.option = '启用'
    card.data.processing = { servers: '9.9.9.9' }
    assert.match(JSON.stringify(read()), /9\.9\.9\.9/)
    card.data.option = '沿用原配置'
    assert.deepEqual(read(), original)
    const legacy = plan(text, false).draft
    const upgraded = attachImportedDns(legacy, 'input')
    assert.equal(attachImportedDns(upgraded, 'input'), upgraded)
    assert.deepEqual(upgraded, plan(text).draft)
    const removed = restore(JSON.stringify(legacy))
    removed.nodes[0].data.dnsLinked = true
    assert.equal(attachImportedDns(removed, 'input'), removed)
    assert.equal(parse(exportFile(result({ ...p, draft: removed }), formats[i])).dns, undefined)
  }
})
test('Mihomo 引用检查区分代理组、编码后的节点名、接口及参数', () => {
  const p = plan(mihomo)
  p.draft.nodes.find((n) => n.data.kind === 'group').data.name = 'Other'
  assert.match(result(p).issue, /dns\.nameserver\[0\].*Relay/)
  const renamed = plan(mihomo)
  const rename = step('rename', 'rename', { x: 0, y: 0 })
  rename.data.processing = { prefix: 'New ' }
  renamed.draft.nodes.push(rename)
  renamed.draft.edges.pop()
  renamed.draft.edges.push(link('group-0', 'rename'), link('rename', 'output'))
  assert.match(result(renamed).issue, /dns\.nameserver-policy\.\+\.test\[0\].*HK 1/)
})
test('Sing-box 检查中转、出站、内部解析标签，删除组后阻止下载', () => {
  const p = plan(JSON.stringify(sing))
  p.draft.nodes = p.draft.nodes.filter((n) => n.data.kind !== 'group')
  p.draft.edges = [link('input', 'dns'), link('dns', 'output')]
  const r = result(p)
  assert.match(r.issue, /dns\.servers\[1\]\.detour.*Relay/)
  assert.throws(() => exportFile(r, formats[1]), /Relay/)
  const broken = structuredClone(sing)
  broken.dns.final = 'gone'
  broken.dns.rules[0].outbound = ['Unknown']
  broken.dns.servers[1].domain_resolver.server = 'missing'
  const issue = result(plan(JSON.stringify(broken))).issue
  assert.match(issue, /dns.final.*gone/)
  assert.match(issue, /dns\.rules\[0\]\.outbound\[0\].*Unknown/)
  assert.match(issue, /dns\.servers\[1\]\.domain_resolver\.server.*missing/)
})
test('跨格式仅映射普通 UDP 及受支持策略，复杂设置明确跳过，显式单元优先', () => {
  for (const [i, text] of [mihomo, JSON.stringify(sing)].entries()) {
    const p = plan(text)
    const other = formats[1 - i]
    const r = result(p, other)
    assert.match(r.dnsNotes.join(' '), /跨格式跳过 DNS.*dns./)
    assert.equal(parse(exportFile(r, other)).dns, undefined)
    assert.equal(previewDns(r, other).config, undefined)
    assert.match(previewDns(r, other).notes.join(' '), /跨格式跳过 DNS/)
    const plain = parse(text)
    plain.dns = i
      ? { servers: [{ type: 'udp', tag: 'd', server: '9.9.9.9' }], strategy: 'ipv4_only' }
      : { enable: true, ipv6: false, nameserver: ['9.9.9.9'] }
    const mapped = parse(exportFile(result(plan(JSON.stringify(plain)), other), other)).dns
    assert.deepEqual(
      mapped,
      i
        ? { enable: true, ipv6: false, nameserver: ['9.9.9.9'] }
        : { servers: [{ type: 'udp', tag: 'dns-1', server: '9.9.9.9' }], strategy: 'ipv4_only' },
    )
  }
  const p = plan(mihomo)
  p.draft.nodes.push(step('dns', 'override', { x: 0, y: 0 }))
  p.draft.edges.pop()
  p.draft.edges.push(link('group-0', 'override'), link('override', 'output'))
  const r = result(p)
  assert.match(r.dnsNotes.join(' '), /覆盖/)
  assert.equal(parse(exportFile(r, formats[0])).dns.nameserver[0], '1.1.1.1')
})
test('Mihomo 仅 DNS 策略依赖的规则集会随文件输出，缺失定义时给出路径', () => {
  const config = parse(mihomo)
  config.dns['nameserver-policy']['rule-set:local'] = '9.9.9.9'
  assert.match(result(plan(JSON.stringify(config))).issue, /dns\.nameserver-policy.*local/)
  config['rule-providers'] = { local: { type: 'file', behavior: 'domain', path: 'local.yaml' } }
  const doc = parse(exportFile(result(plan(JSON.stringify(config))), formats[0]))
  assert.deepEqual(doc['rule-providers'], config['rule-providers'])
})
test('发布重新计算与订阅刷新保留选定 DNS', () => {
  const p = identify(mihomo, '订阅链接', 'https://source.test', false, true)
  const snapshot = {
    output: 'output',
    graph: p.draft,
    inputs: [
      {
        id: 'input',
        text: mihomo,
        mode: '订阅链接',
        raw: 'https://source.test',
        workflow: true,
        edits: [],
        importedDns: p.source.importedDns,
      },
    ],
  }
  const updated = render({ snapshot, updates: { input: mihomo.replace('secret.test', 'other.test') } })
  assert.match(parse(updated.file).dns.nameserver[0], /secret.test/)
})
