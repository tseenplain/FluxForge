import assert from 'node:assert/strict'
import test from 'node:test'
import { subscriptionAddress, parseSource } from '../src/codec.ts'
import { canEditRow, exportFile, modifyRow, project, simulate } from '../src/simulate.ts'
import { clean, connectionError, continueList, continuation, groupNext, groupPrevious, groupOffset, restore, initial } from '../src/model.ts'
import { groupItems, stepName } from '../src/groupLayout.ts'

test('HTTP(S) 订阅地址接受标准 Base64、Base64URL，拒绝其他内容', () => {
  const url = 'https://demo.example.com/sub?token=synthetic'
  assert.equal(subscriptionAddress(url), url)
  assert.equal(subscriptionAddress(Buffer.from(url).toString('base64')), url)
  assert.equal(subscriptionAddress(Buffer.from(url).toString('base64url')), url)
  for (const invalid of ['not a url', Buffer.from('ftp://example.com/a').toString('base64'), 'https://user@example.com/', 'https://example.com:99999']) {
    assert.throws(() => subscriptionAddress(invalid), /订阅地址/)
  }
})

test('真实预览编辑更新最终导出且保留私密参数', () => {
  const row = project(parseSource('trojan://synthetic-password@old.example.com:443#Old')[0])
  assert.equal(canEditRow(row), true)
  const changed = modifyRow(row, { name: '新名称', server: 'new.example.com', port: 8443 })
  assert.equal(changed.name, '新名称')
  assert.equal(changed.server, 'new.example.com')
  assert.equal(changed.port, 8443)
  assert.doesNotMatch(JSON.stringify(changed), /synthetic-password/)
  const graph = initial()
  graph.nodes[0].data.option = '节点文本'
  const source = new Map([['input', { mode: '节点文本', raw: '', rows: [changed] }]])
  const result = simulate(graph, source).get('output')
  const output = exportFile(result, 'Clash / Mihomo')
  assert.match(output, /new\.example\.com/)
  assert.match(output, /8443/)
  assert.match(output, /synthetic-password/)
  assert.throws(() => modifyRow(row, { name: 'Test', server: 'bad://host', port: 70000 }))
})

test('代理组列表自动承接、新列表连续编号、排序撤销恢复以及保存回读', async () => {
  globalThis.window = { addEventListener() {}, setTimeout, clearTimeout }
  const records = new Map()
  globalThis.localStorage = {
    setItem(key, value) { records.set(key, value) },
    removeItem(key) { records.delete(key) },
    getItem(key) { return records.get(key) ?? null },
  }
  globalThis.sessionStorage = { getItem() { return null }, setItem() {} }
  const { current, update, saveWorkspace } = await import('../src/editor.ts')
  update({ insert: 'dedupe->output' })
  current().add('group')
  const first = current().nodes.find((n) => n.data.kind === 'group').id
  current().appendGroup(first)
  current().appendGroupList(first)
  let second = current().inspect
  assert.equal(stepName(current().nodes.find((n) => n.id === first).data), '代理组列表')
  assert.equal(stepName(current().nodes.find((n) => n.id === second).data), '代理组列表2')
  assert.equal(groupOffset(current(), second), 2)
  assert.deepEqual(current().edges.find((e) => continuation(e)), continueList(first, second))
  assert.equal(current().edges.find((e) => e.target === 'output').source, second)
  current().appendGroup(second)
  current().appendGroupList(second)
  let third = current().inspect
  assert.equal(stepName(current().nodes.find((n) => n.id === third).data), '代理组列表3')
  assert.equal(groupOffset(current(), third), 4)
  const original = groupItems(current().nodes.find((n) => n.id === first).data).map((g) => g.name)
  current().moveGroup(first, 0, 1)
  assert.deepEqual(groupItems(current().nodes.find((n) => n.id === first).data).map((g) => g.name), [...original].reverse())
  current().history('undo')
  assert.deepEqual(groupItems(current().nodes.find((n) => n.id === first).data).map((g) => g.name), original)
  current().history('redo')
  assert.deepEqual(groupItems(current().nodes.find((n) => n.id === first).data).map((g) => g.name), [...original].reverse())
  assert.equal(saveWorkspace(), true)
  const saved = restore(records.get(current().workspace))
  assert.equal(saved.nodes.filter((n) => n.data.kind === 'group').length, 3)
  assert.equal(saved.edges.filter(continuation).length, 2)
  assert.equal(groupOffset(saved, third), 4)
  assert.match(connectionError(saved, third, first, groupNext, groupPrevious), /循环/)
  assert.match(connectionError(saved, first, third, groupNext, groupPrevious), /只能连接一路/)
  assert.match(connectionError(saved, 'input', third, groupNext, groupPrevious), /承接端口/)
  const out = simulate(saved).get('output')
  assert.equal(out.issue, '')
  assert.equal(out.groups.length, 5)
  assert.deepEqual(out.groups.slice(0, 2).map((g) => g.name), [...original].reverse())

  const itemsAt = (id) => groupItems(current().nodes.find((n) => n.id === id).data)
  const moved = itemsAt(third)[0]
  const previousEdges = clean(current()).edges
  const undoCount = current().undo.length
  current().moveGroup(third, 0, 1, first)
  assert.equal(current().undo.length, undoCount + 1)
  assert.deepEqual(itemsAt(first)[1], moved)
  assert.deepEqual(itemsAt(third), [])
  assert.equal(groupOffset(current(), second), 3)
  assert.equal(groupOffset(current(), third), 5)
  assert.deepEqual(clean(current()).edges, previousEdges)
  assert.equal(simulate(current()).get('output').groups.length, 5)
  assert.equal(saveWorkspace(), true)
  const emptySaved = restore(records.get(current().workspace))
  assert.equal(emptySaved.nodes.filter((n) => n.data.kind === 'group').length, 3)
  assert.equal(groupItems(emptySaved.nodes.find((n) => n.id === third).data).length, 0)
  assert.equal(groupOffset(emptySaved, second), 3)
  assert.equal(simulate(emptySaved).get('output').groups.length, 5)

  current().history('undo')
  assert.deepEqual(itemsAt(third), [moved])
  current().history('redo')
  assert.deepEqual(itemsAt(third), [])
  current().moveGroup(first, 1, 0, third)
  assert.deepEqual(itemsAt(third), [moved])
  assert.equal(groupOffset(current(), second), 2)
  assert.equal(simulate(current()).get('output').groups.length, 5)
  // Moving the last group out is legal; adding a row to the now-empty list revives it.
  current().moveGroup(third, 0, itemsAt(second).length, second)
  assert.deepEqual(itemsAt(third), [])
  current().appendGroup(third)
  assert.equal(itemsAt(third).length, 1)
  assert.equal(simulate(current()).get('output').groups.length, 6)
})
