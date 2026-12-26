import assert from 'node:assert/strict'
import test from 'node:test'
import { parse } from 'yaml'
import { formats, parseSource } from '../src/codec.ts'
import { clean, initial, link, restore, step, upstreamInputs } from '../src/model.ts'
import { exportFile, project, simulate } from '../src/simulate.ts'
import { findGroupRow, groupItems, rowId } from '../src/groupLayout.ts'

test('从预览定位到正确列表和行，忽略非代理组节点和已移除的行', () => {
  const graph = pipeline(
    group('A'),
    group('B'),
    step('sort', 'sort', { x: 800, y: 0 }),
    group('C'),
    group('D'),
  )
  const { nodes } = restore(JSON.stringify(graph))
  assert.deepEqual(findGroupRow(nodes, 'A'), { id: 'A', index: 0 })
  assert.deepEqual(findGroupRow(nodes, rowId('C', 1)), { id: 'C', index: 1 })
  assert.equal(findGroupRow(nodes, 'sort'), undefined)
  assert.equal(findGroupRow(nodes, rowId('A', 2)), undefined)
})

test('old vertical chains become a single editable list, retaining order, settings and exports', () => {
  const graph = pipeline(
    group('HK', '自动测速', { scope: '名称匹配', keywords: 'HK' }),
    group('JP'),
    group('Main', '手动选择', { scope: '仅上游组' }),
  )
  graph.nodes.forEach((n, i) => (n.position = { x: 0, y: i * 224 }))
  const saved = restore(JSON.stringify({ ...graph, viewport: { x: 33, y: 50, zoom: 0.3 } }))
  assert.equal(saved.nodes.length, 3)
  assert.equal(saved.edges.length, 2)
  assert.equal(saved.viewport, undefined)
  assert.deepEqual(
    saved.nodes.map((n) => n.position.y),
    [0, -52.5, 0],
  )
  assert.deepEqual(
    groupItems(saved.nodes[1].data).map((g) => g.name),
    ['HK', 'JP', 'Main'],
  )
  assert.equal(
    exportFile(simulate(graph, sources).get('output'), formats[0]),
    exportFile(simulate(saved, sources).get('output'), formats[0]),
  )
  assert.deepEqual(restore(JSON.stringify(saved)), saved)
  saved.nodes[1].data.moreGroups[0].option = 'bad'
  assert.throws(() => restore(JSON.stringify(saved)))
})
test('branches and processing steps remain separate when restoring grouped lists', () => {
  const graph = pipeline(
    group('A'),
    group('B'),
    step('sort', 'sort', { x: 800, y: 0 }),
    group('C'),
    group('D'),
  )
  graph.nodes.push(step('output', 'other', { x: 900, y: 0 }))
  graph.edges.push(link('A', 'other'))
  const saved = restore(JSON.stringify(graph))
  assert.deepEqual(
    saved.nodes.map((n) => n.id),
    ['input', 'A', 'B', 'sort', 'C', 'output', 'other'],
  )
  assert.equal(saved.edges.find((e) => e.target === 'other').source, 'A')
  assert.deepEqual(
    groupItems(saved.nodes[4].data).map((g) => g.name),
    ['C', 'D'],
  )
})
test('34 consecutive groups restore in a single list', () => {
  const graph = pipeline(...Array.from({ length: 34 }, (_, i) => group('g' + i)))
  const saved = restore(JSON.stringify(graph))
  assert.equal(saved.nodes.length, 3)
  assert.equal(groupItems(saved.nodes[1].data).length, 34)
  assert.deepEqual(findGroupRow(saved.nodes, rowId('g0', 33)), { id: 'g0', index: 33 })
  assert.equal(simulate(saved, sources).get('output').groups.length, 34)
})
const profiles = parseSource(`proxies:
  - {type: http, name: HK, server: a.example.com, port: 8080}
  - {type: http, name: JP, server: b.example.com, port: 8080}
  - {type: anytls, name: HK, password: fake-pass, server: c.example.com, port: 443}`)
const source = (items) => ({ mode: '节点文本', raw: '', rows: items.map(project) })
const sources = new Map([['input', source(profiles)]])
function pipeline(...steps) {
  const graph = initial()
  graph.nodes[0].data.option = '节点文本'
  graph.nodes.splice(1, 1, ...steps)
  graph.edges = graph.nodes.slice(1).map((n, i) => link(graph.nodes[i].id, n.id))
  return graph
}
function group(id, option = '手动选择', settings = {}) {
  const n = step('group', id, { x: 0, y: 0 })
  Object.assign(n.data, { name: id, option })
  Object.assign(n.data.group, settings)
  return n
}
test('nested groups use final unique names and update when the group is renamed', () => {
  const hk = group('HK', '自动测速', { scope: '名称匹配', keywords: 'hk，香港', interval: 60 })
  const top = group('Main', '手动选择', { scope: '仅上游组' })
  const graph = pipeline(hk, top)
  const cache = new Map()
  const run = () => simulate(graph, sources, cache).get('output')
  const result = run()
  assert.equal(result.issue, '')
  const doc = parse(exportFile(result, formats[0]))
  assert.deepEqual(
    doc.proxies.map((p) => p.name),
    ['HK (2)', 'JP', 'HK (3)'],
  )
  const [auto, main] = doc['proxy-groups']
  assert.deepEqual(auto.proxies, ['HK (2)', 'HK (3)'])
  assert.equal(auto.type, 'url-test')
  assert.equal(auto.interval, 60)
  assert.deepEqual(main, { name: 'Main', type: 'select', proxies: ['HK'] })
  hk.data.name = 'Fast'
  const json = JSON.parse(exportFile(run(), formats[1])).outbounds
  assert.equal(json[3].type, 'urltest')
  assert.equal(json[3].interval, '60s')
  assert.deepEqual(json[3].outbounds, ['HK', 'HK (2)'])
  assert.deepEqual(json[4], { tag: 'Main', type: 'selector', outbounds: ['Fast'] })
  assert.doesNotMatch(JSON.stringify(result), /fake-pass/)
})
test('members follow interleaving, deduplication and sorting across branches', () => {
  const a = group('A'),
    b = group('B'),
    merge = step('merge', 'merge', { x: 0, y: 0 })
  merge.data.option = '交替合并'
  const sort = step('sort', 'sort', { x: 0, y: 0 })
  sort.data.option = '名称降序'
  const graph = pipeline(a, merge, step('dedupe', 'dedupe', { x: 0, y: 0 }), sort)
  const other = step('input', 'other', { x: 0, y: 0 })
  other.data.option = '节点文本'
  graph.nodes.push(other, b)
  graph.edges.push(link('other', 'B'), link('B', 'merge'))
  const inputs = new Map([
    ['input', source(profiles.slice(0, 2))],
    ['other', source(profiles.slice(1))],
  ])
  const out = simulate(graph, inputs).get('output')
  assert.equal(out.after.length, 3)
  const doc = parse(exportFile(out, formats[0]))
  assert.deepEqual(
    doc['proxy-groups'].map((g) => g.proxies),
    [
      ['JP', 'HK'],
      ['JP', 'HK (2)'],
    ],
  )
})
test('多路输入的同名成员按来源选择，断开、重连、调整顺序后仍指向同一节点', () => {
  const g = pipeline(group('Pick', '手动选择', { scope: '节点输入', picks: [['other', 'HK']] }))
  const other = step('input', 'other', { x: 0, y: 240 })
  other.data.option = '节点文本'
  g.nodes.push(other)
  g.edges.push(link('other', 'Pick'))
  const saved = restore(JSON.stringify(g))
  const inputs = new Map([
    ['input', source(profiles.slice(0, 2))],
    ['other', source(profiles.slice(2))],
  ])
  const cache = new Map()
  const result = () => simulate(saved, inputs, cache).get('output')
  assert.deepEqual(result().sourceIds, ['input', 'input', 'other'])
  assert.deepEqual(parse(exportFile(result(), formats[0]))['proxy-groups'][0].proxies, ['HK (2)'])
  const disconnected = saved.edges.pop()
  assert.ok(result().issue)
  saved.edges.unshift(disconnected)
  assert.deepEqual(JSON.parse(exportFile(result(), formats[1])).outbounds.at(-1).outbounds, ['HK'])
  assert.deepEqual(result().groups[0].members, [0])
})

test('直接多输入去重按接线顺序保留首条，修改依据会重新计算', () => {
  const g = initial()
  const other = step('input', 'other', { x: 0, y: 240 })
  g.nodes[0].data.option = other.data.option = '节点文本'
  g.nodes.push(other)
  g.edges.push(link('other', 'dedupe'))
  const inputs = new Map([
    ['input', source(profiles.slice(0, 2))],
    ['other', source(profiles.slice(1))],
  ])
  const cache = new Map()
  const result = () => simulate(g, inputs, cache).get('output')
  assert.deepEqual(result().sourceIds, ['input', 'input', 'other'])
  assert.equal(parse(exportFile(result(), formats[0])).proxies.length, 3)
  g.nodes[1].data.option = '节点名称'
  assert.deepEqual(result().sourceIds, ['input', 'input'])
  g.edges.reverse()
  assert.deepEqual(result().sourceIds, ['other', 'other'])
})
test('按输入单元标识动态选择整路成员，保持其他组、间接接线和草稿', () => {
  const g = pipeline(
    step('dedupe', 'd', { x: 350, y: 0 }),
    group('A', '手动选择', { scope: '节点输入', inputIds: ['other'] }),
    group('B', '手动选择', { scope: '节点输入', inputIds: ['input'] }),
  )
  const other = step('input', 'other', { x: 0, y: 240 })
  other.data.option = '节点文本'
  g.nodes.push(other)
  g.edges.push(link('other', 'A'))
  const saved = restore(JSON.stringify(g))
  assert.deepEqual(upstreamInputs(saved, 'A'), ['input', 'other'])
  const inputs = new Map([
    ['input', source(profiles.slice(0, 2))],
    ['other', source(profiles.slice(2))],
  ])
  const result = () => simulate(saved, inputs).get('output')
  assert.deepEqual(
    result().groups.map((group) => group.members),
    [[2], [0, 1]],
  )
  assert.deepEqual(
    parse(exportFile(result(), formats[0]))['proxy-groups'].map((g) => g.proxies),
    [['HK (2)'], ['HK', 'JP']],
  )
  other.data.name = '备用'
  inputs.set('other', source(profiles.slice(1)))
  assert.deepEqual(
    result().groups.map((group) => group.members),
    [
      [2, 3],
      [0, 1],
    ],
  )
  const settings = saved.nodes.find((n) => n.id === 'A').data.group
  settings.inputIds = []
  assert.ok(result().issue)
  settings.inputIds = [1]
  assert.throws(() => restore(JSON.stringify(saved)))
})
test('empty, reserved, conflicting and unsupported groups block download', () => {
  const a = group('A', '手动选择', { scope: '指定协议', protocol: 'AnyTLS' })
  const f = step('filter', 'f', { x: 0, y: 0 })
  f.data.option = 'HTTP'
  assert.match(simulate(pipeline(a, f), sources).get('f').issue, /没有成员/)
  const b = group('B')
  b.data.name = 'A'
  assert.match(simulate(pipeline(a, b), sources).get('B').issue, /重名/)
  b.data.name = 'DIRECT'
  assert.match(simulate(pipeline(b), sources).get('B').issue, /内置/)
  for (const strategy of ['故障转移', '负载均衡']) {
    const graph = pipeline(group('X', strategy))
    const out = simulate(graph, sources).get('output')
    assert.equal(
      parse(exportFile(out, formats[0]))['proxy-groups'][0].type,
      strategy === '故障转移' ? 'fallback' : 'load-balance',
    )
    assert.throws(() => exportFile(out, formats[1]), /仅支持 Mihomo/)
    graph.nodes.at(-1).data.option = formats[1]
    assert.match(simulate(graph, sources).get('output').issue, /仅支持 Mihomo/)
  }
})
test('group settings persist without importing source data into the draft', () => {
  const g = pipeline(group('Asia', '自动测速', { scope: '名称匹配', keywords: '日本,JP' }))
  const raw = JSON.stringify({ ...clean(g), title: g.title })
  assert.deepEqual(restore(raw), { ...g, viewport: undefined })
  assert.throws(() => restore(raw.replace('"interval":300', '"interval":0')))
  assert.doesNotMatch(raw, /fake-pass|example.com/)
})

test('节点输入按名称定位，重名节点可分别选择，旧草稿只更新默认标题', () => {
  const g = pipeline(group('Asia', '手动选择', { scope: '节点输入', picks: ['HK (2)', 'JP'] }))
  g.nodes[0].data.name = '订阅输入 2'
  const saved = restore(JSON.stringify({ ...clean(g), title: g.title }))
  assert.equal(saved.nodes[0].data.name, '节点输入 2')
  const result = simulate(saved, sources).get('output')
  assert.deepEqual(result.groups[0].members, [1, 2])
  assert.deepEqual(parse(exportFile(result, formats[0]))['proxy-groups'][0].proxies, ['JP', 'HK (2)'])
  assert.equal(result.after.length, 3)
  saved.nodes[0].data.name = '家里的订阅输入'
  assert.equal(restore(JSON.stringify(saved)).nodes[0].data.name, '家里的订阅输入')
  saved.nodes[1].data.group.picks = []
  assert.match(simulate(saved, sources).get('Asia').issue, /没有成员/)
  saved.nodes[1].data.group.picks = [1]
  assert.throws(() => restore(JSON.stringify(saved)))
})
test('grouped exports can be imported as node sources with an explicit group count', () => {
  const r = simulate(pipeline(group('Europe'), group('Second', '自动测速')), sources).get('output')
  for (const format of formats) {
    let groups = 0
    assert.deepEqual(
      parseSource(exportFile(r, format), (n) => {
        groups += n
      }).map((p) => p.name),
      ['HK', 'JP', 'HK (2)'],
    )
    assert.equal(groups, 2)
  }
})
