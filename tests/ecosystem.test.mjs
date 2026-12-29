import test from 'node:test'
import assert from 'node:assert/strict'
import { parse } from 'yaml'
import { initial, restore, link, step } from '../src/model.ts'
import {
  builtinTemplates,
  templateDraft,
  sourceCode,
  fromCanvas,
  flowRef,
  overlay,
  saveVersion,
  library,
  resolveLive,
} from '../src/templates.ts'
import { selectionDraft, expandOne } from '../src/subflows.ts'
import { simulate, exportFile } from '../src/simulate.ts'
import { nodeSource } from '../src/workflowImport.ts'
import { loadedText, parsedSource } from '../src/sourceState.ts'
import { readCollection, addRules, online } from '../src/ruleLibrary.ts'
import { formats } from '../src/codec.ts'
import { render } from '../server/render.mjs'

const text = 'trojan://secret@a.example.com:443#HK\ntrojan://test@b.example.com:443#JP'
const sources = new Map([['input', nodeSource(text, '节点文本', text)]])
function graph(kind) {
  const draft = initial()
  draft.nodes[0].data.option = '节点文本'
  const middle = step(kind, 'middle', { x: 320, y: 0 })
  draft.nodes[1] = middle
  draft.edges = [link('input', 'middle'), link('middle', 'output')]
  return draft
}
const output = (d) => simulate(restore(JSON.stringify(d)), sources).get('output')
test('内置模板可运行，JSON/YAML 和画布修改保留未知字段', () => {
  for (const t of builtinTemplates) {
    const d = templateDraft(t.versions[0].raw)
    for (const r of simulate(d).values()) assert.equal(r.issue, '')
  }
  const d = graph('rename')
  d.future = { answer: 42 }
  d.nodes[1].data.extra = { unknown: 'abc' }
  const raw = sourceCode(JSON.stringify(d), true)
  const next = templateDraft(raw)
  next.nodes[1].data.name = '处理'
  const result = JSON.parse(fromCanvas(next, '新模板', raw))
  assert.equal(result.nodes[1].data.extra.unknown, 'abc')
  assert.equal(result.nodes[1].data.name, '处理')
  assert.equal(result.future.answer, 42)
  assert.doesNotMatch(JSON.stringify(result), /secret/)
  assert.equal(overlay({ v: 1, k: 0 }, { v: 1, k: 5 }, { v: 2, k: 3 }).k, 5)
  assert.deepEqual(overlay({ v: 1, k: 0 }, { v: 1, k: 5 }, { v: 2, k: 3 }), { v: 2, k: 5 })
})
test('快捷模式只在关联 DNS 时从新输入加载并持久化原配置', () => {
  const config =
    'dns: {enable: true, nameserver: [1.1.1.1]}\nproxies: [{name: HK, type: http, server: a.test, port: 8080}]'
  const input = parsedSource('节点文本', config, config, true, true)
  assert.ok(input.importedDns)
  assert.equal(loadedText.get(input).importedDns, input.importedDns)
  assert.equal(parsedSource('节点文本', config, config, true).importedDns, undefined)
})
test('条件过滤按节点或整批执行，变量缺失时阻止输出', () => {
  const d = graph('condition')
  const mid = d.nodes[1]
  mid.data.processing = { field: 'name', pattern: '^HK' }
  assert.deepEqual(
    output(d).after.map((r) => r.name),
    ['HK'],
  )
  mid.data.option = '不匹配'
  assert.deepEqual(
    output(d).after.map((r) => r.name),
    ['JP'],
  )
  mid.data.processing = { field: 'count', pattern: '3' }
  assert.equal(output(d).after.length, 2)
  const rename = graph('rename')
  rename.nodes[1].data.processing = { prefix: '{{global.brand}}-{{index}}-', variables: 'global.brand=Demo' }
  assert.equal(output(rename).after[0].name, 'Demo-01-HK')
  rename.nodes[1].data.processing.variables = ''
  assert.match(simulate(rename, sources).get('middle').issue, /global.brand/)
  assert.throws(() => exportFile(output(rename), formats[0]))
})
test('固定和跟随引用、快照、选区封装、展开与循环路径', () => {
  const store = new Map()
  globalThis.localStorage = { getItem: (k) => store.get(k), setItem: (k, v) => store.set(k, v) }
  const inner = graph('rename')
  inner.nodes[1].data.processing = { prefix: 'v1-' }
  const old = saveVersion(library(), '标签', JSON.stringify(inner))
  const outer = graph('subflow')
  outer.nodes[1].data.flow = flowRef(old)
  const frozen = JSON.parse(JSON.stringify(outer))
  inner.nodes[1].data.processing.prefix = 'v2-'
  const next = saveVersion(library(), '标签', JSON.stringify(inner), old.id)
  assert.equal(output(resolveLive(outer, library())).after[0].name, 'v1-HK')
  outer.nodes[1].data.option = '跟随最新'
  assert.equal(output(resolveLive(outer, library())).after[0].name, 'v2-HK')
  assert.equal(
    output({ title: outer.title, ...expandOne(outer, outer.nodes[1], true) }).after[0].name,
    'v1-HK',
  )
  const published = render({
    snapshot: {
      graph: frozen,
      output: 'output',
      inputs: [{ id: 'input', mode: '节点文本', text, workflow: false, edits: [] }],
    },
  })
  assert.match(published.file, /v1-HK/)
  assert.throws(() => saveVersion(library(), '循环', JSON.stringify(outer), old.id), /循环引用/)
  assert.equal(library().find((t) => t.id === next.id).versions.length, 2)
  inner.nodes[1].selected = true
  assert.equal(selectionDraft(inner, '选区').nodes.length, 3)
  const rolled = saveVersion(library(), '标签', next.versions[0].raw, old.id)
  assert.equal(rolled.versions.length, 3)
  const child = saveVersion(library(), '派生', rolled.versions[0].raw, undefined, { id: old.id, version: 1 })
  assert.throws(
    () => saveVersion(library(), '标签', rolled.versions[0].raw, old.id, { id: child.id, version: 1 }),
    /标签 → 派生 → 标签/,
  )
  assert.equal(output(resolveLive(outer, library())).after[0].name, 'v1-HK')
})
test('在线规则解析与去重，客户端更新和模板字段进入输出', () => {
  const d = graph('rule')
  const { rules, skipped } = readCollection(
    "payload:\n  - '+.demo.test'\n  - 'exact.test'\n  - '*.bad.test'",
    'DIRECT',
    'domain',
  )
  assert.equal(skipped, 1)
  assert.deepEqual(
    rules.map((r) => r.type),
    ['DOMAIN-SUFFIX', 'DOMAIN'],
  )
  const r = online[0]
  const remote = {
    type: 'RULE-SET',
    value: r.id,
    target: 'REJECT',
    remote: { url: r.url, behavior: r.behavior, interval: 86400 },
  }
  d.nodes[1].data.rules = addRules(
    [{ type: 'MATCH', value: '', target: 'DIRECT' }],
    [remote, ...rules, ...rules],
    [],
  )
  d.nodes[2].data.extensions = { [formats[0]]: { 'future-setting': { keep: 1 } } }
  const doc = parse(exportFile(output(d), formats[0]))
  assert.equal(doc.rules.length, 4)
  assert.equal(doc.rules.at(-1), 'MATCH,DIRECT')
  assert.equal(doc['rule-providers'].reject.url, r.url)
  assert.equal(doc['future-setting'].keep, 1)
  d.nodes[2].data.option = formats[1]
  assert.match(output(d).issue, /RULE-SET/)
  d.nodes[2].data.extensions = { [formats[1]]: { outbounds: [] } }
  assert.match(output(d).issue, /对应单元/)
  assert.match(
    readCollection('payload:\n  - IP-CIDR,10.0.0.0/8,no-resolve', 'DIRECT', 'classical').rules[0].value,
    /10.0/,
  )
})
