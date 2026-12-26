import test from 'node:test'
import assert from 'node:assert/strict'
import { parse } from 'yaml'
import { identify, nodeSource } from '../src/workflowImport.ts'
import { relayYaml } from './mixed.mjs'
import { simulate, exportFile } from '../src/simulate.ts'
import { initial, restore, step, link as wire } from '../src/model.ts'
import { formats, parseSource } from '../src/codec.ts'

const yaml = `proxies:
  - {type: http, name: a, server: a.example.com, port: 80, password: private-value}
  - {type: http, name: b, server: b.example.com, port: 80}
  - {type: http, name: c, server: c.example.com, port: 80}
proxy-groups:
  - {name: Main, type: select, proxies: [c, Auto, DIRECT, a]}
  - {name: Auto, type: url-test, proxies: [b, a], interval: 180, url: 'https://demo.example.com/t'}
rules: [MATCH,Main]`
const plan = (s, only = false) => identify(s, '节点文本', s, only)
test('Mihomo subscriptions retain shared member lists, SS methods, HTTP UDP and test tolerance', () => {
  const config = `proxies:
  - {type: ss, name: A, password: test-only, server: a.example.com, port: 443, cipher: 2022-blake3-aes-128-gcm, skip-cert-verify: false}
  - {type: ss, name: B, password: test-only, server: b.example.com, port: 443, cipher: aes-256-cfb}
  - {type: http, name: C, server: c.example.com, port: 8443, tls: true, udp: true}
  - {type: socks5, name: D, server: d.example.com, port: 1080, tls: false, udp: true}
proxy-groups:
  - {name: Pick, type: select, proxies: [Auto, DIRECT, REJECT]}
  - {name: Auto, type: url-test, proxies: &list [C, A, D, B], interval: 300, tolerance: 50}
  - {name: Fallback, type: fallback, proxies: *list}`
  const w = plan(config)
  assert.equal(w.skipped, undefined)
  assert.equal(w.count, 4)
  const result = output(w)
  const exported = parse(exportFile(result, formats[0]))
  assert.deepEqual(
    exported.proxies.map((p) => p.cipher),
    ['2022-blake3-aes-128-gcm', 'aes-256-cfb', undefined, undefined],
  )
  assert.equal(exported.proxies[2].udp, true)
  const groups = exported['proxy-groups']
  assert.equal(groups[0].tolerance, 50)
  assert.deepEqual(groups[0].proxies, ['C', 'A', 'D', 'B'])
  assert.deepEqual(groups[2].proxies, groups[0].proxies)
  assert.throws(
    () => plan(config.replace('proxies: *list', 'proxies: [' + Array(150).fill('*list').join(',') + ']')),
    /无法解析/,
  )
})
test('Trojan TLS flags survive workflow imports, deduplication and both output formats', () => {
  const entry = 'type: trojan, password: test-only, port: 443, server: example.com, sni: example.com'
  const config = `proxies:
  - {name: A, ${entry}, skip-cert-verify: true}
  - {name: B, ${entry}, skip-cert-verify: false}
  - {name: C, ${entry}}`
  const w = plan(config)
  assert.ok(w.notes.some((note) => note.includes('跳过 TLS')))
  assert.equal(output(w).after.length, 2)
  for (const format of formats) {
    const saved = exportFile(output(w), format)
    const roundtrip = parseSource(saved)
    assert.equal(roundtrip[0].skipCertVerify, true)
    assert.equal(roundtrip[1].skipCertVerify, undefined)
    assert.equal(roundtrip[0].sni, 'example.com')
    assert.equal(output(plan(saved)).after.length, 2)
  }
  assert.throws(() => plan(config.replace('true', '"true"')), /布尔值/)
  const link = 'trojan://test@example.com:443?'
  for (const flag of ['allowInsecure=1', 'insecure=true', 'skip-cert-verify=1']) {
    assert.equal(parseSource(link + flag)[0].skipCertVerify, true)
  }
  assert.equal(parseSource(link + 'allowInsecure=0')[0].skipCertVerify, undefined)
  assert.throws(() => parseSource(link + 'allowInsecure=1&insecure=false'), /重复/)
  assert.throws(() => parseSource(link + 'insecure=yes'), /证书验证选项/)
})
function output(w) {
  const result = simulate(w.draft, new Map([['input', w.source]])).get('output')
  assert.equal(result.issue, '')
  return result
}
test('recognizes forward and mixed references, preserves group order, urls and exact members', () => {
  const w = plan(yaml)
  assert.equal(w.skipped, undefined)
  assert.equal(w.count, 3)
  assert.deepEqual(
    w.draft.nodes.map((n) => n.data.kind),
    ['input', 'group', 'output'],
  )
  assert.equal(w.draft.nodes[1].data.name, 'Auto')
  assert.doesNotMatch(JSON.stringify(w.draft), /private-value|example.com/)
  assert.deepEqual(restore(JSON.stringify(w.draft)).nodes, w.draft.nodes)
  const results = output(w)
  const groups = parse(exportFile(results, formats[0]))['proxy-groups']
  assert.deepEqual(groups[1].proxies, ['c', 'Auto', 'DIRECT', 'a'])
  assert.deepEqual(groups[0].proxies, ['b', 'a'])
  assert.equal(groups[0].url, 'https://demo.example.com/t')
  const sing = exportFile(results, formats[1])
  assert.equal(JSON.parse(sing).outbounds.at(-2).interval, '180s')
  const roundtrip = plan(sing)
  assert.equal(roundtrip.format, 'Sing-box')
  assert.deepEqual(parse(exportFile(output(roundtrip), formats[0]))['proxy-groups'], groups)
  w.draft.nodes[1].data.name = 'Fast'
  assert.deepEqual(JSON.parse(exportFile(output(w), formats[1])).outbounds.at(-1).outbounds, [
    'c',
    'Fast',
    'DIRECT',
    'a',
  ])
})
test('导入组勾选后保留子组和内置策略，添加新节点不影响其他组', () => {
  const w = plan(yaml)
  const data = w.draft.nodes[1].data
  data.moreGroups[0].group.picks = ['b', 'c']
  w.draft = restore(JSON.stringify(w.draft))
  const groups = parse(exportFile(output(w), formats[0]))['proxy-groups']
  assert.deepEqual(groups[1].proxies, ['c', 'Auto', 'DIRECT', 'b'])
  assert.deepEqual(groups[0].proxies, ['b', 'a'])
  w.draft.nodes[1].data.moreGroups[0].group.picks = []
  assert.deepEqual(JSON.parse(exportFile(output(w), formats[1])).outbounds.at(-1).outbounds, [
    'Auto',
    'DIRECT',
  ])
})
test('多输入导入组从原配置解析引用，避免引用其他路同名节点', () => {
  const w = plan(yaml)
  const n = step('input', 'other', { x: 0, y: 300 })
  n.data.option = '节点文本'
  const extra = plan('proxies: [{type: http, name: a, server: other.example.com, port: 80}]')
  w.draft.nodes.push(n)
  w.draft.edges.unshift(wire('other', 'group-0'))
  const inputs = new Map([
    ['input', w.source],
    ['other', extra.source],
  ])
  const result = simulate(restore(JSON.stringify(w.draft)), inputs).get('output')
  assert.equal(result.issue, '')
  assert.deepEqual(parse(exportFile(result, formats[0]))['proxy-groups'][0].proxies, ['b', 'a (2)'])
})
test('工作流保留 Mihomo 自定义 GLOBAL 组、嵌套引用与成员顺序', () => {
  const raw = yaml.replace('name: Main', 'name: GLOBAL').replace('port: 80', 'port: "80"')
  const w = plan(raw)
  assert.equal(w.skipped, undefined)
  const result = output(w)
  const exported = exportFile(result, formats[0])
  assert.equal(parse(exported)['proxy-groups'][1].name, 'GLOBAL')
  assert.deepEqual(parse(exported)['proxy-groups'][1].proxies, ['c', 'Auto', 'DIRECT', 'a'])
  assert.equal(output(plan(exported)).groups.length, 2)
  assert.match(plan(raw.replace('name: GLOBAL', 'name: REJECT')).skipped, /内置策略名/)
})
test('TUIC、具名直连、VMess 和中转依赖在两种输出中保持一致', () => {
  const w = plan(relayYaml)
  assert.equal(w.skipped, undefined)
  const original = parseSource(relayYaml)
  assert.equal(original.length, 6)
  assert.equal(original[2].skipCertVerify, true)
  assert.equal(original[3].skipCertVerify, undefined)
  assert.equal(original[1].tuic.relay, 'native')
  assert.equal(original[1].tuic.disableSni, false)
  assert.doesNotMatch(JSON.stringify(output(w)), /fake-tuic-password|01234567/)
  for (const format of formats) {
    const file = exportFile(output(w), format)
    assert.deepEqual(parseSource(file), original)
    assert.equal(output(plan(file)).groups.length, 2)
  }
  w.draft.nodes[1].data.name = 'NewRelay'
  const out = JSON.parse(exportFile(output(w), formats[1])).outbounds
  assert.deepEqual(
    out.slice(4, 6).map((p) => p.detour),
    ['NewRelay', 'NewRelay'],
  )
  assert.deepEqual(out[0], { tag: 'Local', type: 'direct' })
  assert.equal(out[1].password, 'fake-tuic-password')
  assert.equal(out[1].tls.insecure, true)
  assert.equal(out[1].congestion_control, 'bbr')
  assert.deepEqual(out[1].tls.alpn, ['h3'])
})
test('普通节点输入只保留必要的中转组，缺失或循环依赖不允许导出', () => {
  const graph = initial()
  graph.nodes[0].data.option = '节点文本'
  const source = nodeSource(relayYaml, '节点文本', relayYaml)
  const result = simulate(graph, new Map([['input', source]])).get('output')
  assert.equal(result.issue, '')
  assert.deepEqual(
    result.groups.map((g) => g.name),
    ['Relay'],
  )
  const file = parse(exportFile(result, formats[0]))
  assert.equal(file.proxies[4]['dialer-proxy'], 'Relay')
  assert.deepEqual(file['proxy-groups'][0].proxies, ['Local', 'Q', 'M', 'S'])
  assert.throws(() => exportFile({ ...result, groups: [] }, formats[0]), /中转目标缺失/)
  assert.match(plan(relayYaml.replace('[Local, Q, M, S]', '[H, Q]')).skipped, /循环/)
  assert.throws(() => parseSource(relayYaml.replace('reduce-rtt: false', 'reduce-rtt: 123')), /布尔值/)
  assert.throws(() => parseSource(relayYaml.replace('password: fake-tuic-password, ', '')), /身份参数/)
})
test('cycle or missing references require explicit nodes-only import', () => {
  for (const s of [
    yaml.replace('[b, a]', '[Main]'),
    yaml.replace('[b, a]', '[z]'),
    yaml.replace('url-test', 'bad'),
  ]) {
    assert.ok(plan(s).skipped)
    assert.equal(plan(s, true).skipped, undefined)
    assert.equal(output(plan(s, true)).after.length, 3)
  }
})
test('link batches, base64 and native drafts are recognized without including credentials', () => {
  const links = 'trojan://test-value@test.example.com:443#JP'
  const b64 = Buffer.from(links).toString('base64')
  const w = identify(b64, '订阅链接', 'https://test.example.com/private-url')
  assert.equal(w.format, 'Base64 · 节点链接')
  assert.equal(output(w).after.length, 1)
  assert.doesNotMatch(JSON.stringify(w.draft), /private-url|test-value/)
  assert.equal(plan(links).draft.nodes[1].data.kind, 'dedupe')
  assert.equal(plan(JSON.stringify(initial())).format, 'FluxForge JSON')
  assert.throws(() => plan('{"nodes":[],"edges":[]}'), /无效/)
  assert.throws(() => plan('not a config'), /缺少|无法|无效/)
})
