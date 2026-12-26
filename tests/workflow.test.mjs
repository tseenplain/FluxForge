import test from 'node:test'
import assert from 'node:assert/strict'
import { clean, connectionError, initial, link, restore, step } from '../src/model.ts'
import { simulate } from '../src/simulate.ts'

test('sample preview removes four duplicate records and supports alternate criteria', () => {
  const graph = initial()
  const r = simulate(graph)
  assert.equal(r.get('input').after.length, 28)
  assert.equal(r.get('output').after.length, 24)
  graph.nodes[1].data.option = '服务器地址'
  assert.equal(simulate(graph).get('output').after.length, 12)
})
test('代理组列表、节点去重与合并允许多路输入，输出仍为单路，拒绝循环和重复连接', () => {
  const graph = initial()
  graph.nodes.push(step('merge', 'm', { x: 0, y: 0 }), step('input', 'b', { x: 0, y: 0 }))
  assert.equal(connectionError(graph, 'b', 'dedupe'), '')
  assert.match(connectionError(graph, 'b', 'output'), /合并/)
  graph.edges.push(link('b', 'dedupe'))
  assert.match(connectionError(graph, 'b', 'dedupe'), /已连接/)
  const combined = simulate(restore(JSON.stringify(graph))).get('dedupe')
  assert.equal(combined.before.length, 56)
  assert.equal(combined.after.length, 24)
  graph.edges = [link('input', 'm'), link('m', 'dedupe'), link('dedupe', 'output')]
  assert.equal(connectionError(graph, 'b', 'm'), '')
  graph.edges.push(link('b', 'm'))
  assert.match(connectionError(graph, 'dedupe', 'm'), /循环/)
  assert.match(connectionError(graph, 'input', 'm'), /已连接/)
  assert.equal(simulate(graph).get('output').after.length, 24)
})
test('恢复代理组链不能删除汇合点上的额外输入', () => {
  const graph = initial()
  const a = step('group', 'a', { x: 300, y: 0 })
  const b = step('group', 'b', { x: 600, y: 0 })
  b.data.name = '汇总组'
  graph.nodes.splice(1, 1, a, b, step('input', 'other', { x: 0, y: 250 }))
  graph.edges = [link('input', 'a'), link('a', 'b'), link('b', 'output')]
  assert.equal(connectionError(graph, 'other', 'b'), '')
  graph.edges.push(link('other', 'b'))
  for (const edges of [graph.edges, [...graph.edges].reverse()]) {
    const saved = restore(JSON.stringify({ ...graph, edges }))
    assert.deepEqual(saved.edges, edges)
    const result = simulate(saved).get('output')
    assert.equal(result.groups[0].members.length, 28)
    assert.equal(result.groups[1].members.length, 56)
  }
})
test('restoration accepts only a consistent graph and preserves view and options', () => {
  const graph = initial()
  graph.viewport = { x: 8, y: 9, zoom: 0.92 }
  graph.nodes[0].data.collapsed = true
  assert.deepEqual(restore(JSON.stringify(graph)), graph)
  graph.edges.push(link('bad-id', 'output'))
  assert.throws(() => restore(JSON.stringify(graph)))
  assert.throws(() => restore('not json'))
})
test('unpublished input is excluded from storage and blocks example output', () => {
  const graph = initial()
  Object.assign(graph.nodes[0].data, { option: '订阅链接', secret: 'private-input' })
  assert.ok(!JSON.stringify(clean(graph)).includes('private-input'))
  assert.equal(simulate(graph).get('output').after.length, 0)
  assert.ok(simulate(graph).get('output').issue)
})
test('disconnected output does not reuse stale results', () => {
  const graph = initial()
  graph.edges.pop()
  assert.equal(simulate(graph).get('output').issue, '等待连接')
})
