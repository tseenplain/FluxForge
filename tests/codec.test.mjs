import { anyTlsYaml, mixedYaml, vlessBatch } from './mixed.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseSource, serialize, formats } from '../src/codec.ts'
import { simulate, project, exportFile, countUnverified } from '../src/simulate.ts'
import { initial, step, link } from '../src/model.ts'
const b64 = (s) => Buffer.from(s).toString('base64url')
const uuid = '01234567-89ab-cdef-abcd-000000000001'
const examples = [
  'vless://' +
    uuid +
    '@one.example.com:443?security=tls&type=ws&host=cdn.example.com&path=%2Fws&sni=one.example.com#%E9%A6%99%E6%B8%AF',
  'trojan://test%3Aonly@two.example.com:443?sni=two.example.com#Tokyo',
  'ss://' + b64('aes-256-gcm:dummy:pass') + '@[2001:db8::3]:8443#SS',
  'vmess://' +
    b64(
      JSON.stringify({
        v: '2',
        ps: 'VM',
        add: 'four.example.com',
        port: 443,
        id: uuid,
        aid: 0,
        net: 'tcp',
        tls: 'tls',
      }),
    ),
]
test('URI, Base64, Mihomo YAML and sing-box JSON preserve four synthetic profiles', () => {
  const parsed = parseSource(examples.join('\n'))
  assert.equal(parsed[0].name, '香港')
  assert.equal(parsed[0].path, '/ws')
  assert.equal(parsed[1].credential, 'test:only')
  assert.equal(parsed[2].credential, 'dummy:pass')
  assert.deepEqual(parsed, parseSource(b64(examples.join('\r\n'))))
  for (const format of formats) assert.deepEqual(parseSource(serialize(parsed, format)), parsed)
})
test('refuse unsupported, insecure or invalid fields without reporting secret values', () => {
  for (const bad of [
    examples[0].replace('security=tls', 'security=reality'),
    'trojan://secret@example.com:0',
    'ss://invalid',
    'vmess://bad',
    'proxies: []',
    'proxies: [{type: trojan, name: x, password: secret, port: 443, server: two.example.com, tls: false, skip-cert-verify: true}]',
    'outbounds: [{type: unknown}]',
    '???',
  ])
    assert.throws(
      () => parseSource(bad),
      (err) => !err.message.includes('secret'),
    )
  assert.throws(() => parseSource(examples[0] + '\ninvalid'), /第 2 行/)
  assert.throws(() => parseSource('x'.repeat(1024 * 1024 + 1)), /1 MiB/)
})
test('two sources, full identity deduplication, masked preview, incremental execution', () => {
  const g = initial()
  g.nodes.push(step('input', 'b', { x: 0, y: 1 }), step('merge', 'm', { x: 1, y: 1 }))
  g.nodes[0].data.option = g.nodes[3].data.option = '节点文本'
  g.edges = [link('input', 'm'), link('b', 'm'), link('m', 'dedupe'), link('dedupe', 'output')]
  const source = (lines) => ({
    mode: '节点文本',
    raw: '',
    rows: parseSource(lines.join('\n')).map(project),
  })
  const sources = new Map([
    ['input', source(examples.slice(0, 3))],
    ['b', source([examples[1].replace('#Tokyo', '#JP'), examples[1].replace('test', 'other'), examples[3]])],
  ])
  const cache = new Map()
  const a = simulate(g, sources, cache)
  assert.equal(a.get('m').after.length, 6)
  assert.equal(a.get('output').after.length, 5)
  assert.ok(!JSON.stringify(a.get('output')).includes('test:only'))
  assert.equal(parseSource(exportFile(a.get('output'), formats[0])).length, 5)
  g.nodes[1].data.option = '服务器地址'
  const b = simulate(g, sources, cache)
  assert.equal(a.get('m'), b.get('m'))
  assert.equal(b.get('output').after.length, 4)
  g.nodes[1].data.option = '节点名称'
  assert.equal(simulate(g, sources, cache, undefined, true).get('output').issue, '等待重算')
  assert.equal(simulate(g, sources, cache, 'dedupe', true).get('output').issue, '等待重算')
  assert.equal(simulate(g, sources, cache, 'output', true).get('output').issue, '')
  g.nodes[3].data.option = '示例订阅'
  assert.match(simulate(g, sources, cache).get('m').issue, /混合/)
})
test('duplicate labels have distinct output names, empty output cannot download', () => {
  const [p] = parseSource(examples[0])
  const copy = parseSource(serialize([p, p], formats[1]))
  assert.deepEqual(
    copy.map((p) => p.name),
    ['香港', '香港 (2)'],
  )
  assert.throws(() => serialize([], formats[0]))
})

const fullConfig = `# Synthetic full configuration
mixed-port: 8888
mode: rule
proxies:
  - name: Example
    type: vless
    server: test.example.com
    port: 443
    uuid: 01234567-89ab-cdef-abcd-000000000001
    network: ws
    tls: true
    servername: test.example.com
    ws-opts:
      path: /example
      headers:
        Host: test.example.com
        X-Example-Route: sample-header-value
    smux:
      enabled: true
      protocol: smux
      max-connections: 4
      min-streams: 4
      padding: true
proxy-groups:
  - name: Group
    type: select
    proxies: [Example, DIRECT]
rules:
  - MATCH,Group`
test('Mihomo WS extra headers and smux round trip through both formats', () => {
  const list = parseSource(fullConfig)
  assert.equal(list[0].path, '/example')
  assert.equal(list[0].headers['X-Example-Route'], 'sample-header-value')
  assert.equal(list[0].multiplex.max_connections, 4)
  for (const format of formats) assert.deepEqual(parseSource(serialize(list, format)), list)
  const out = JSON.parse(serialize(list, 'Sing-box')).outbounds[0]
  assert.equal(out.transport.headers.Host, 'test.example.com')
  assert.equal(out.transport.headers['X-Example-Route'], 'sample-header-value')
  assert.deepEqual(out.multiplex, {
    enabled: true,
    protocol: 'smux',
    padding: true,
    max_connections: 4,
    min_streams: 4,
  })
  assert.throws(() => parseSource(fullConfig.replace('min-streams', 'max-streams')), /冲突/)
  assert.throws(() => parseSource(fullConfig.replace('X-Example-Route', 'host')), /重复/)
})
test('custom WS headers and multiplex settings distinguish records without leaking values to preview', () => {
  const g = initial()
  g.nodes[0].data.option = '节点文本'
  const rows = [
    fullConfig,
    fullConfig.replace('X-Example-Route', 'x-example-route'),
    fullConfig.replace('sample-header-value', 'other-value'),
    fullConfig.replace('padding: true', 'padding: false'),
  ].map((text) => project(parseSource(text)[0]))
  const r = simulate(g, new Map([['input', { mode: '节点文本', raw: '', rows }]])).get('output')
  assert.equal(r.after.length, 3)
  assert.ok(!JSON.stringify(r).includes('sample-header-value'))
  assert.match(exportFile(r, formats[0]), /sample-header-value/)
})

const httpConfig = `mixed-port: 7890
allow-lan: false
mode: rule
log-level: info
proxies:
  - name: Demo
    type: http
    server: demo.example.com
    port: 8443
    tls: true
    username: "demo-account"
    password: "test-only-pass"
proxy-groups:
  - name: Proxy
    type: select
    proxies: [Demo, DIRECT]
rules:
  - MATCH,Proxy`
test('HTTP proxy supports TLS, optional credentials and headers without exporting UUID', () => {
  const [plain] = parseSource(
    'proxies: [{type: http, name: Public, server: public.example.com, port: 80, tls: false}]',
  )
  const [secure] = parseSource(httpConfig + '\n')
  const [withHeaders] = parseSource(
    httpConfig.replace(
      'tls: true',
      'tls: true\n    sni: sample.example.com\n    headers: {Host: sample.example.com, X-Test: token}',
    ),
  )
  for (const p of [plain, secure, withHeaders]) {
    for (const format of formats) {
      const file = serialize([p], format)
      assert.deepEqual(parseSource(file), [p])
      assert.ok(!file.includes('uuid'))
    }
  }
  const outbound = JSON.parse(serialize([secure], formats[1])).outbounds[0]
  assert.equal(outbound.type, 'http')
  assert.equal(outbound.username, 'demo-account')
  assert.equal(outbound.password, 'test-only-pass')
  assert.equal(outbound.tls.enabled, true)
})
test('HTTP authentication is private and part of full identity', () => {
  const g = initial()
  g.nodes[0].data.option = '节点文本'
  const rows = [
    httpConfig,
    httpConfig,
    httpConfig.replace('demo-account', 'other-user'),
    httpConfig.replace('test-only-pass', 'second-pass'),
  ].map((s) => project(parseSource(s)[0]))
  const result = simulate(g, new Map([['input', { mode: '节点文本', raw: '', rows }]])).get('output')
  assert.equal(result.after.length, 3)
  assert.equal(result.after[0].protocol, 'HTTP')
  assert.doesNotMatch(JSON.stringify(result), /demo-account|test-only-pass|other-user|second-pass/)
})

test('mixed YAML imports all five entries and preserves their private attributes', () => {
  const rows = parseSource(mixedYaml)
  assert.deepEqual(
    rows.map((p) => p.type),
    ['vless', 'socks5', 'vless', 'http', 'http'],
  )
  assert.equal(rows[0].reality.shortId, '00123456')
  assert.equal(rows[0].flow, '')
  assert.equal(rows[0].fingerprint, 'chrome')
  assert.equal(rows[1].udp, true)
  assert.deepEqual(parseSource(serialize(rows, formats[0])), rows)
  const out = JSON.parse(serialize(rows, formats[1])).outbounds
  assert.equal(out[0].tls.reality.short_id, '00123456')
  assert.equal(out[0].tls.utls.fingerprint, 'chrome')
  assert.equal(out[1].version, '5')
  assert.equal(out[1].type, 'socks')
  assert.equal(out[2].transport.headers['X-Demo'], 'private-header')
  assert.deepEqual(
    parseSource(serialize(rows, formats[1])).map((p) => p.type),
    rows.map((p) => p.type),
  )
  assert.doesNotMatch(
    JSON.stringify(rows.map(project)),
    /example-key|demo-socks|demo-password|private-header|00123456/,
  )
})
test('SOCKS5 credentials, UDP and REALITY fields are included in full identity', () => {
  const g = initial()
  g.nodes[0].data.option = '节点文本'
  const rows = [
    mixedYaml,
    mixedYaml.replace('00123456', '00ab0000').replace('demo-socks', 'other-socks'),
    mixedYaml.replaceAll('udp: true', 'udp: false'),
  ].flatMap((y) => parseSource(y).map(project))
  const r = simulate(g, new Map([['input', { mode: '节点文本', raw: '', rows }]])).get('output')
  assert.equal(r.after.length, 10)
  assert.equal(JSON.parse(exportFile(r, formats[1])).outbounds.filter((p) => p.network === 'tcp').length, 3)
})
test('unsupported fields identify the nested key but omit values', () => {
  assert.throws(
    () => parseSource(mixedYaml.replace('short-id: 00123456', 'extra-field: hidden-test-value')),
    (e) =>
      e.message.includes('第 1 项') &&
      e.message.includes('reality-opts.extra-field') &&
      !e.message.includes('hidden-test-value'),
  )
})
test('AnyTLS and HTTP preserve authentication and TLS settings in both formats', () => {
  const profiles = parseSource(anyTlsYaml)
  for (const format of formats) assert.deepEqual(parseSource(serialize(profiles, format)), profiles)
  const out = JSON.parse(serialize(profiles, formats[1])).outbounds
  assert.equal(out[2].type, 'anytls')
  assert.equal(out[2].password, '001234')
  assert.equal(out[2].uuid, undefined)
  assert.deepEqual(out[2].tls, { enabled: true, server_name: 'cdn.example.com' })
  assert.equal(out[3].tls.insecure, true)
  assert.equal(out[4].tls.insecure, true)
  const rows = profiles.map(project)
  assert.equal(rows[2].protocol, 'AnyTLS')
  assert.doesNotMatch(JSON.stringify(rows), /001234|test-only/)
  const g = initial()
  g.nodes[0].data.option = '节点文本'
  const r = simulate(g, new Map([['input', { mode: '节点文本', raw: '', rows }]])).get('output')
  assert.equal(r.after.length, 5)
  assert.equal(countUnverified(r.after), 2)
  assert.equal(countUnverified([rows[2]]), 0)
})

test('invalid entries report distinct problems without disclosing credentials', () => {
  const invalid = anyTlsYaml
    .replaceAll('password: 001234, ', '')
    .replace('tls: true, username', 'tls: false, username')
  assert.throws(
    () => parseSource(invalid),
    (e) =>
      /第 3 项 · anytls · 缺少 password/.test(e.message) &&
      /第 5 项 · http · 跳过证书验证需要启用 TLS/.test(e.message) &&
      !/第 4 项|test-only|sample/.test(e.message),
  )
  assert.throws(
    () => parseSource(anyTlsYaml.replace('skip-cert-verify: true', 'skip-cert-verify: "true"')),
    /布尔值/,
  )
  assert.throws(
    () => parseSource(anyTlsYaml.replace('type: anytls', 'type: anytls, tls: false')),
    /需要启用 TLS/,
  )
  const restricted = parseSource(anyTlsYaml.replace('type: anytls', 'type: anytls, udp: false'))
  assert.throws(() => serialize(restricted, formats[1]), /udp: false/)
  assert.deepEqual(parseSource(serialize(restricted, formats[0])), restricted)
})
test('Mihomo VLESS 默认模板字段和数字字符串端口在导入、去重和导出时归一化', () => {
  const fields = 'alterId: 0, cipher: auto, encryption: none, ip-version: dual'
  const plain = 'type: vless, server: demo.example.com, uuid: ' + uuid + ', tls: true, network: tcp'
  const raw = `proxies:
  - {name: A, ${plain}, port: "443", ${fields}}
  - {name: A, ${plain}, port: 443}`
  const pair = parseSource(raw)
  assert.deepEqual(pair[0], pair[1])
  assert.equal(pair[0].port, 443)
  for (const format of formats) assert.deepEqual(parseSource(serialize([pair[0]], format)), [pair[0]])
  const graph = initial()
  graph.nodes[0].data.option = '节点文本'
  const sources = new Map([['input', { mode: '节点文本', raw, rows: pair.map(project) }]])
  assert.equal(simulate(graph, sources).get('output').after.length, 1)
  for (const field of ['alterId', 'cipher', 'encryption', 'ip-version']) {
    assert.throws(
      () => parseSource(raw.replace(fields, field + ': private-value')),
      (e) => e.message.includes(field) && !e.message.includes('private-value'),
    )
  }
  for (const invalid of ['0', '65536', '0x50', '4e2', '443.0', ' 443', '443/tcp']) {
    assert.throws(() => parseSource(raw.replace('"443"', JSON.stringify(invalid))), /端口/)
  }
})
test('VLESS at item 21 retains explicit certificate settings and remains distinct from verified peers', () => {
  const profiles = parseSource(vlessBatch)
  assert.equal(profiles.length, 22)
  const pair = profiles.slice(20)
  assert.equal(countUnverified(profiles.map(project)), 1)
  for (const format of formats) assert.deepEqual(parseSource(serialize(pair, format)), pair)
  const [explicit, normal] = JSON.parse(serialize(pair, formats[1])).outbounds
  assert.equal(explicit.tls.insecure, true)
  assert.equal(explicit.tls.server_name, 'demo.example.com')
  assert.equal(normal.tls.insecure, undefined)
  const g = initial()
  g.nodes[0].data.option = '节点文本'
  const sources = new Map([['input', { mode: '节点文本', raw: '', rows: pair.map(project) }]])
  assert.equal(simulate(g, sources).get('output').after.length, 2)
  assert.throws(
    () => parseSource(vlessBatch.replace('skip-cert-verify: true', 'skip-cert-verify: "true"')),
    /第 21 项.*布尔值/,
  )
  assert.throws(() => parseSource(vlessBatch.replace('tls: true', 'tls: false')), /第 21 项.*需要启用 TLS/)
  const [reality] = parseSource(
    mixedYaml.replace('client-fingerprint:', 'skip-cert-verify: true, client-fingerprint:'),
  )
  const tls = JSON.parse(serialize([reality], formats[1])).outbounds[0].tls
  assert.equal(tls.insecure, true)
  assert.equal(tls.utls.fingerprint, 'chrome')
  assert.equal(tls.reality.short_id, '00123456')
})
