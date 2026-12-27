import test from 'node:test'
import { previewKeys } from '../src/groups.ts'
import { restore } from '../src/model.ts'
import assert from 'node:assert/strict'
import { parseSource, formats } from '../src/codec.ts'
import { identify, nodeSource } from '../src/workflowImport.ts'
import {
  changeRows,
  copyRows,
  exportFile,
  modifyRow,
  project,
  restoreRows,
  simulate,
} from '../src/simulate.ts'

const text = 'trojan://test-only@a.example.com:443#A\ntrojan://other@b.example.com:443#B'
const source = () => nodeSource(text, '节点文本', text)
const extra = () => parseSource('trojan://synthetic@c.example.com:443#C').map(project)

test('中转设置可指向组、节点或 DIRECT，清除后两种格式均移除引用', () => {
  const config = `proxies:
  - {type: trojan, name: A, server: a.test, port: 443, password: test-only}
  - {type: trojan, name: B, server: b.test, port: 443, password: other}
proxy-groups:
  - {type: select, name: Relay, proxies: [A]}`
  const { draft, source } = identify(config, '节点文本', config)
  for (const dialer of ['Relay', 'A', 'DIRECT', '']) {
    source.rows[1] = modifyRow(source.rows[1], { name: 'B', server: 'b.test', port: 443, dialer })
    const r = simulate(draft, new Map([['input', source]])).get('output')
    assert.equal(r.issue, '')
    assert.equal(r.after[1].dialer, dialer || undefined)
    assert.equal(JSON.parse(exportFile(r, formats[1])).outbounds[1].detour, dialer || undefined)
    assert.equal(parseSource(exportFile(r, formats[0]))[1].dialer, dialer || undefined)
  }
})

test('预览顺序在画布还原后保留，策略引用按组独立移除且不得清空组', () => {
  const config = `proxies:
  - {type: direct, name: A}
  - {type: direct, name: B}
proxy-groups:
  - {type: select, name: First, proxies: [A, DIRECT, B, REJECT]}
  - {type: select, name: Second, proxies: [First, DIRECT]}`
  const { draft, source } = identify(config, '节点文本', config)
  const output = draft.nodes.find((n) => n.id === 'output')
  const get = () => simulate(restore(JSON.stringify(draft)), new Map([['input',source]])).get('output')
  const [a,b] = previewKeys(source.rows, ['input','input'])
  output.data.preview = [
    {group:'', order:[b,a]},
    {group:'First', order:['@REJECT',a,b], removed:['DIRECT']},
    {group:'Second', removed:['First']},
  ]
  const result = get()
  assert.equal(result.issue,'')
  assert.deepEqual(result.after.map((r) => r.name), ['B','A'])
  assert.deepEqual(result.groups[0].sequence,['REJECT',1,0])
  assert.deepEqual(result.groups[1].sequence,['DIRECT'])
  output.data.preview[2].removed.push('DIRECT')
  assert.match(get().issue,/没有成员/)
})

test('预览复制保留完整连接和外部中转，行及草稿不暴露凭证', () => {
  const config =
    'proxies: [{type: trojan, name: A, server: a.example.com, port: 443, password: test-only, dialer-proxy: Next}]'
  const profiles = parseSource(config)
  const rows = profiles.map(project)
  assert.deepEqual(parseSource(copyRows(rows)), profiles)
  assert.doesNotMatch(JSON.stringify(rows), /test-only/)
  assert.throws(() => copyRows([]), /请选择/)
  assert.throws(() => copyRows([{ name: '示例' }]), /真实节点/)
})

test('批量增删、编辑和恢复沿用原序号并重排新增行，支持清空和重新添加', () => {
  const s = source()
  const patch = { name: 'Edited', server: 'new.example.com', port: 443 }
  s.rows[1] = modifyRow(s.rows[1], patch)
  const first = changeRows(s, { edits: [[1, patch]] }, new Set([s.rows[0]]), extra())
  assert.deepEqual(first.metadata.kept, [1])
  assert.deepEqual(restoreRows(source(), first.metadata).rows, first.next.rows)
  const second = changeRows(first.next, first.metadata, new Set([first.next.rows[0]]), extra())
  assert.deepEqual(
    restoreRows(source(), second.metadata).rows.map((r) => r.name),
    ['C', 'C'],
  )
  const empty = changeRows(second.next, second.metadata, new Set(second.next.rows))
  assert.deepEqual(restoreRows(source(), empty.metadata).rows, [])
  const back = changeRows(empty.next, empty.metadata, new Set(), extra())
  assert.equal(parseSource(copyRows(restoreRows(source(), back.metadata).rows))[0].credential, 'synthetic')
  assert.throws(() => changeRows(s, {}, new Set(), Array(999).fill(s.rows[0])), /1000/)
  assert.equal(s.rows.length, 2)
})

test('导入工作流删除节点时保留组顺序、内置策略和规则，恢复后两种格式均可导出', () => {
  const config = `proxies:
  - {type: trojan, name: A, server: a.test, port: 443, password: test-only}
  - {type: trojan, name: B, server: b.test, port: 443, password: other}
proxy-groups:
  - {type: select, name: Pick, proxies: [A, DIRECT, B]}
rules: ["MATCH,Pick"]`
  const plan = () => identify(config, '节点文本', config)
  const { source: s, draft } = plan()
  const { next, metadata } = changeRows(s, {}, new Set([s.rows[0]]), extra())
  for (const input of [next, restoreRows(plan().source, metadata)]) {
    const result = simulate(draft, new Map([['input', input]])).get('output')
    assert.equal(result.issue, '')
    assert.deepEqual(result.groups[0].sequence, ['DIRECT', 0])
    for (const format of formats) {
      const encoded = exportFile(result, format)
      assert.doesNotMatch(encoded, /test-only/)
      assert.deepEqual(
        parseSource(encoded).map((p) => p.name),
        ['B', 'C'],
      )
    }
  }
})

test('普通节点输入保留的中转组在删除前置行后重排成员', () => {
  const config = `proxies:
  - {type: direct, name: Skip}
  - {type: trojan, name: A, server: a.test, port: 443, password: test-only}
  - {type: trojan, name: B, server: b.test, port: 443, password: other, dialer-proxy: Pick}
proxy-groups:
  - {type: select, name: Pick, proxies: [A, DIRECT]}`
  const s = nodeSource(config, '节点文本', config)
  const { next } = changeRows(s, {}, new Set([s.rows[0]]))
  assert.deepEqual(next.requiredGroups[0].sequence, [0, 'DIRECT'])
  assert.deepEqual(s.requiredGroups[0].sequence, [1, 'DIRECT'])
})
