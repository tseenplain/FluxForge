import test from 'node:test'
import assert from 'node:assert/strict'
import { parse } from 'yaml'
import { matchRule, parseRuleLine, ruleIssue, ruleLine } from '../src/rules.ts'
import { formats } from '../src/codec.ts'
import { identify } from '../src/workflowImport.ts'
import { restore } from '../src/model.ts'
import { simulate, exportFile } from '../src/simulate.ts'

const yaml = `proxies:
  - {name: Tokyo, type: http, server: demo.example.com, port: 8080}
proxy-groups:
  - {name: Proxy, type: select, proxies: [Tokyo,DIRECT]}
rules:
  - DOMAIN,login.example.com,DIRECT
  - DOMAIN-SUFFIX,example.com,Proxy
  - DOMAIN-KEYWORD,ads,REJECT
  - IP-CIDR,192.0.2.0/24,Tokyo,no-resolve
  - IP-CIDR6,2001:db8::/32,Proxy
  - MATCH,DIRECT`
function plan(text = yaml) {
  const { draft, source, skipped } = identify(text, '节点文本', text)
  assert.equal(skipped, undefined)
  const cache = new Map()
  const sources = new Map([['input', source]])
  return { draft, run: () => simulate(draft, sources, cache).get('output') }
}

test('分流按优先级匹配，域名后缀遵守标签边界，IPv4 和 IPv6 分开处理', () => {
  const { rules } = plan().run()
  assert.equal(rules.length, 6)
  for (const [host, expected] of [
    ['LOGIN.EXAMPLE.COM.', 0],
    ['example.com', 1],
    ['ads.example.com', 1],
    ['ads.test', 2],
    ['notexample.com', 5],
    ['192.0.2.255', 3],
    ['192.0.3.0', 5],
    ['2001:db8::10', 4],
    ['2001:db9::1', 5],
  ])
    assert.equal(matchRule(rules, host), expected)
  const disabled = parseRuleLine('# DOMAIN,login.example.com,DIRECT')
  assert.equal(matchRule([disabled, ...rules.slice(1)], 'login.example.com'), 1)
  assert.equal(ruleLine(disabled), '# DOMAIN,login.example.com,DIRECT')
})

test('检查失效策略、重复、网段和兜底顺序，缺失规则集时仍保留其余规则', () => {
  const match = parseRuleLine('MATCH,DIRECT')
  const domain = parseRuleLine('DOMAIN,example.com,Proxy')
  assert.match(ruleIssue([domain], ['Other']), /目标无效/)
  assert.match(ruleIssue([match, domain]), /无法命中/)
  assert.match(ruleIssue([domain, { ...domain, target: 'DIRECT' }]), /重复/)
  assert.match(ruleIssue([parseRuleLine('IP-CIDR,192.0.2.0/33,DIRECT')]), /网段无效/)
  assert.match(ruleIssue([parseRuleLine('IP-CIDR6,192.0.2.0/24,DIRECT')]), /网段无效/)
  assert.throws(() => parseRuleLine('MATCH,abc,REJECT'))
  const bad = identify(yaml.replace('DOMAIN-KEYWORD', 'RULE-SET'), '节点文本', '')
  assert.ok(bad.notes.some((n) => n.includes('未导入')))
  assert.equal(bad.draft.nodes.find((n) => n.data.kind === 'rule').data.rules.length, 5)
  assert.equal(bad.ruleReport.skipped, 1)
  assert.match(bad.ruleReport.reasons[0], /第 3 条.*缺少规则集/)
})

test('Mihomo 混合规则完整往返，规则集地址只在来源和导出中出现', () => {
  const raw = yaml.replace(
    'rules:',
    `rule-providers:
  demo: {type: http, behavior: domain, url: 'https://download.example.com/private-rule-key', interval: 86400}
  extra: {type: inline, behavior: domain, payload: ['example.org']}
rules:
  - AND,((NETWORK,UDP),(DST-PORT,443),(NOT,((RULE-SET,extra)))),REJECT
  - DOMAIN-REGEX,^test[0-9]{1,3},DIRECT
  - DST-PORT,80/443,Proxy
  - GEOSITE,cn,DIRECT
  - GEOIP,CN,DIRECT,no-resolve
  - RULE-SET,demo,Proxy,no-resolve`,
  )
  const info = identify(raw, '订阅链接', 'https://example.com/private-link')
  assert.deepEqual(info.ruleReport, { skipped: 0, reasons: [], providers: 2, extra: false })
  const { draft, run } = plan(raw)
  assert.equal(run().rules.length, 12)
  assert.doesNotMatch(JSON.stringify([draft, run()]), /private-rule-key/)
  const out = parse(exportFile(run(), formats[0]))
  assert.deepEqual(out.rules, parse(raw).rules)
  assert.deepEqual(out['rule-providers'], parse(raw)['rule-providers'])
  assert.throws(() => exportFile(run(), formats[1]), /暂不支持转换/)
  draft.nodes[2].data.rules[5].disabled = true
  assert.deepEqual(Object.keys(parse(exportFile(run(), formats[0]))['rule-providers']), ['extra'])
  draft.nodes[2].data.rules[0].value = '((RULE-SET,gone),(NETWORK,UDP))'
  assert.match(run().issue, /缺少规则集/)
})

test('不支持的条件、重复、失效目标与兜底后的规则逐项报告', () => {
  const raw =
    yaml.replace(
      'rules:',
      `rules:
  - UNKNOWN,secret-value,DIRECT
  - DOMAIN,example.org,missing
  - DOMAIN,login.example.com,DIRECT`,
    ) + '\n  - GEOIP,CN,DIRECT'
  const info = identify(raw, '节点文本', '')
  assert.equal(info.ruleReport.skipped, 4)
  assert.equal(info.draft.nodes[2].data.rules.length, 6)
  assert.doesNotMatch(JSON.stringify(info.ruleReport), /secret-value/)
})

test('sing-box 附加设置和不支持的动作不再导致规则表整体丢失', () => {
  const raw = JSON.stringify({
    outbounds: [{ type: 'http', server: 'example.com', server_port: 8080, tag: 'Proxy' }],
    route: {
      auto_detect_interface: true,
      rules: [
        { action: 'sniff' },
        { domain_suffix: ['example.org', 'example.net'], outbound: 'Proxy' },
        { domain_regex: '^cdn', action: 'reject' },
      ],
      final: 'Proxy',
    },
  })
  const info = identify(raw, '节点文本', '')
  assert.equal(info.ruleReport.extra, true)
  assert.equal(info.ruleReport.skipped, 1)
  assert.deepEqual(plan(raw).run().rules.map(ruleLine), [
    'DOMAIN-SUFFIX,example.org,Proxy',
    'DOMAIN-SUFFIX,example.net,Proxy',
    'DOMAIN-REGEX,^cdn,REJECT',
    'MATCH,Proxy',
  ])
})

test('导入、草稿、两格式导出和回读保留策略目标、规则顺序与节点数', () => {
  const { draft, run } = plan()
  assert.deepEqual(
    draft.nodes.map((n) => n.data.kind),
    ['input', 'group', 'rule', 'output'],
  )
  assert.deepEqual(restore(JSON.stringify(draft)).nodes, JSON.parse(JSON.stringify(draft)).nodes)
  const result = run()
  assert.equal(result.issue, '')
  assert.equal(result.after.length, 1)
  const clash = exportFile(result, formats[0])
  assert.deepEqual(parse(clash).rules, parse(yaml).rules)
  const sing = exportFile(result, formats[1])
  const config = JSON.parse(sing)
  assert.equal(config.route.final, 'DIRECT')
  assert.equal(config.route.rules[2].action, 'reject')
  assert.equal(config.outbounds.filter((o) => o.tag === 'DIRECT').length, 1)
  for (const text of [clash, sing]) {
    const restored = plan(text).run()
    assert.equal(restored.issue, '')
    assert.deepEqual(
      restored.rules.map((r) => [r.type, r.value, r.target]),
      result.rules.map((r) => [r.type, r.value, r.target]),
    )
  }
})

test('编辑、停用和引用变化使缓存失效，错误状态禁止导出', () => {
  const { draft, run } = plan()
  const node = draft.nodes[2]
  const original = run()
  assert.equal(run(), original)
  node.data.rules[0].disabled = true
  assert.equal(run().rules.length, 5)
  node.data.option = '停用'
  assert.equal(parse(exportFile(run(), formats[0])).rules, undefined)
  node.data.option = '启用'
  draft.nodes[1].data.name = 'Other'
  assert.ok(run().issue)
  assert.throws(() => exportFile(run(), formats[0]))
  node.data.rules = [parseRuleLine('MATCH,REJECT')]
  assert.equal(JSON.parse(exportFile(run(), formats[1])).route.rules[0].action, 'reject')
  node.data.rules = [{ type: 'BAD' }]
  assert.throws(() => restore(JSON.stringify(draft)))
})
