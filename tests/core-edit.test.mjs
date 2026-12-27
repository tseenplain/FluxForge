import test from 'node:test'
import assert from 'node:assert/strict'
import { parse } from 'yaml'
import { step, link, restore } from '../src/model.ts'
import { exportFile, simulate } from '../src/simulate.ts'
import { nodeSource } from '../src/workflowImport.ts'
import { formats } from '../src/codec.ts'
import { previewKeys } from '../src/groups.ts'

const text = ['HK-01', 'HK-02', 'Exit']
  .map((name, i) => 'trojan://test@n' + i + '.example.com:443#' + name)
  .join('\n')
const source = nodeSource(text, '节点文本', text)
const sources = new Map([['input', source]])
function workflow(...types) {
  const nodes = ['input', ...types, 'output'].map((k, i) => step(k, k, { x: i * 330, y: 0 }))
  nodes[0].data.option = '节点文本'
  const graph = { title: '编辑', nodes, edges: nodes.slice(1).map((n, i) => link(nodes[i].id, n.id)) }
  const get = (k) => nodes.find((n) => n.id === k).data
  const run = () => simulate(restore(JSON.stringify(graph)), sources).get('output')
  return { graph, get, run }
}
test('重命名捕获组、连续编号、前后缀和联动引用，不污染同源分支', () => {
  const { graph, get, run } = workflow('chain', 'rule', 'rename')
  get('chain').processing = { target: 'HK-01', pattern: 'Exit' }
  get('rule').rules = [{ type: 'MATCH', value: '', target: 'HK-02' }]
  get('rename').processing = {
    pattern: '^hk-(\\d+)$',
    ignoreCase: true,
    replace: '香港$1',
    prefix: 'X',
    suffix: '-{n}',
  }
  const result = run()
  assert.equal(result.issue, '')
  assert.deepEqual(
    result.after.map((r) => r.name),
    ['X香港01-01', 'X香港02-02', 'Exit'],
  )
  assert.equal(result.rules[0].target, 'X香港02-02')
  assert.equal(result.after[2].dialer, 'X香港01-01')
  assert.equal(source.rows[0].name, 'HK-01')
  assert.equal(source.rows[2].dialer, undefined)
  get('rename').processing = { pattern: '[' }
  assert.match(simulate(graph, sources).get('rename').issue, /正则/)
})
test('正则筛选和仅选部分节点重命名', () => {
  const { get, run } = workflow('filter', 'rename')
  get('filter').processing = { pattern: '^HK' }
  get('rename').processing = {
    prefix: 'VIP-',
    selected: [previewKeys(source.rows, ['input', 'input', 'input'])[1]],
  }
  assert.deepEqual(
    run().after.map((r) => r.name),
    ['HK-01', 'VIP-HK-02'],
  )
})
test('代理组作前置时跳过前置成员，可清除链路', () => {
  const { get, run } = workflow('group', 'chain')
  get('group').name = 'Relay'
  Object.assign(get('group').group, { scope: '名称匹配', keywords: 'HK' })
  get('chain').processing = { target: 'Relay' }
  const result = run()
  assert.deepEqual(
    result.after.map((r) => r.dialer),
    [undefined, undefined, 'Relay'],
  )
  assert.equal(parse(exportFile(result, formats[0])).proxies[2]['dialer-proxy'], 'Relay')
  assert.equal(JSON.parse(exportFile(result, formats[1])).outbounds[2].detour, 'Relay')
  get('chain').option = '清除中转'
  assert.equal(run().after[2].dialer, undefined)
})
test('基础和 DNS 设置持久化、双格式导出与兼容诊断', () => {
  const { get, run, graph } = workflow('basic', 'dns')
  get('basic').processing = { port: 9091, lan: false, level: 'warning' }
  get('dns').processing = { servers: '9.9.9.9\n1.1.1.1', ipv6: true }
  const yaml = parse(exportFile(run(), formats[0]))
  assert.equal(yaml['mixed-port'], 9091)
  assert.deepEqual(yaml.dns.nameserver, ['9.9.9.9', '1.1.1.1'])
  get('output').option = formats[1]
  const doc = JSON.parse(exportFile(run(), formats[1]))
  assert.equal(doc.inbounds[0].listen_port, 9091)
  assert.equal(doc.log.level, 'warn')
  assert.equal(doc.dns.servers[1].server, '1.1.1.1')
  get('dns').processing.servers = 'https://dns.example.com/dns-query'
  assert.match(run().issue, /仅支持 IP/)
  get('basic').processing.port = 70000
  assert.match(simulate(graph, sources).get('basic').issue, /端口/)
})

test('前置目标跟随重命名，新增分支保持原始值', () => {
  const { graph, get, run } = workflow('rename', 'chain')
  const [key] = previewKeys(source.rows, ['input', 'input', 'input'])
  get('chain').processing = { target: 'HK-01', targetKey: key, pattern: '^Exit' }
  get('rename').processing = { prefix: 'New ', selected: [key] }
  graph.nodes.push(step('output', 'second', { x: 400, y: 300 }))
  graph.edges.push(link('input', 'second'))
  assert.equal(run().after[2].dialer, 'New HK-01')
  assert.equal(simulate(graph, sources).get('second').after[2].dialer, undefined)
})

test('Mihomo DNS 分域策略、增强模式与全局 IPv6 随配置导出', () => {
  const { get, run, graph } = workflow('dns', 'basic')
  get('dns').processing = { policy: '+.test 9.9.9.9', dnsMode: 'fake-ip' }
  get('basic').processing = { ipv6: true }
  const doc = parse(exportFile(run(), formats[0]))
  assert.equal(doc.ipv6, true)
  assert.equal(doc.dns['enhanced-mode'], 'fake-ip')
  assert.equal(doc.dns['nameserver-policy']['+.test'], '9.9.9.9')
  get('dns').processing.policy = 'invalid'
  assert.match(simulate(graph, sources).get('dns').issue, /分域策略/)
})
