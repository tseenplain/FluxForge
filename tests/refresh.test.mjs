import test from 'node:test'
import assert from 'node:assert/strict'
import { refreshRows } from '../src/refresh.ts'
import { nodeSource } from '../src/workflowImport.ts'
import { changeRows, copyRows, restoreRows } from '../src/simulate.ts'
import { previewKeys } from '../src/groups.ts'
import { parseSource } from '../src/codec.ts'

const source = (text) => nodeSource(text, '订阅链接', 'https://example.test/feed')
const node = (name, host, password = 'fake', port = 443) =>
  'trojan://' + password + '@' + host + '.test:' + port + '#' + name
const text = [node('A', 'a'), node('B', 'b'), node('C', 'c')].join('\n')

test('换序、改名与凭证轮换后保留手动名称、中转及原排序键，未编辑的端口跟随来源', () => {
  const saved = {
    text,
    edits: [[0, { name: 'Local', server: 'a.test', port: 443, dialer: 'B', fields: ['name', 'dialer'] }]],
  }
  const old = restoreRows(source(text), saved)
  const next = [node('B2', 'b'), node('D', 'd'), node('A', 'a', 'rotated', 8443)].join('\n')
  const result = refreshRows(old, saved, source(next), next)
  const restored = restoreRows(source(next), result.changes)
  assert.deepEqual(
    restored.rows.map((r) => r.name),
    ['Local', 'B2', 'D'],
  )
  assert.equal(restored.rows[0].dialer, 'B2')
  assert.equal(restored.rows[0].port, 8443)
  assert.equal(parseSource(copyRows(restored.rows))[0].credential, 'rotated')
  assert.deepEqual(
    previewKeys(restored.rows, ['i', 'i', 'i']).slice(0, 2),
    previewKeys(old.rows, ['i', 'i', 'i']).slice(0, 2),
  )
  const again = refreshRows(restored, { text: next, ...result.changes }, source(text), text)
  assert.equal(again.source.rows[0].dialer, 'B')
})

test('保留手动增删和显式清除中转，即使来源再次提供中转', () => {
  const raw =
    'proxies: [{type: trojan, server: a.test, port: 443, password: fake, name: A, dialer-proxy: DIRECT}, {type: direct, name: B}]'
  const edits = [[0, { name: 'A', server: 'a.test', port: 443, dialer: '', fields: ['dialer'] }]]
  const old = restoreRows(source(raw), { edits })
  const changed = changeRows(old, { edits }, new Set([old.rows[1]]), source(node('Extra', 'e')).rows)
  const { source: refreshed } = refreshRows(
    changed.next,
    { text: raw, ...changed.metadata },
    source(raw),
    raw,
  )
  assert.deepEqual(
    refreshed.rows.map((r) => r.name),
    ['A', 'Extra'],
  )
  assert.equal(refreshed.rows[0].dialer, undefined)
})

test('相同地址多个候选不按数组位置套用修改', () => {
  const old = [node('A', 'a'), node('B', 'a')].join('\n')
  const next = [node('C', 'a'), node('D', 'a')].join('\n')
  assert.throws(() => refreshRows(source(old), { text: old, edits: [] }, source(next), next), /无法唯一匹配/)
})
