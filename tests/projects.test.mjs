import assert from 'node:assert/strict'
import test from 'node:test'

test('新建工程拥有独立画布，删除按工程标识执行，写入失败保留当前工程', async () => {
  globalThis.window = { addEventListener() {}, setTimeout, clearTimeout }
  const records = new Map()
  globalThis.localStorage = {
    setItem(key, value) {
      records.set(key, value)
    },
    removeItem(key) {
      records.delete(key)
    },
    getItem(key) {
      return records.get(key) ?? null
    },
  }
  globalThis.sessionStorage = {
    getItem() {
      return null
    },
    setItem() {},
  }
  const { createProject, deleteProject, openWorkspace, current, projectList, projectDraft } =
    await import('../src/editor.ts')
  const original = current().workspace
  current().edit('input', { name: '原有输入' })
  createProject('  工程一  ')
  const first = current().workspace
  assert.equal(current().title, '工程一')
  assert.equal(current().nodes[0].data.name, '节点输入')
  assert.equal(current().undo.length, 0)
  openWorkspace(original)
  assert.equal(current().nodes[0].data.name, '原有输入')
  assert.equal(current().undo.length, 1)
  deleteProject(first)
  assert.equal(projectDraft(first), undefined)
  assert.equal(records.has(first), false)
  assert.throws(() => createProject('   '), /工程名称/)
  const write = localStorage.setItem
  localStorage.setItem = () => {
    throw new DOMException('full', 'QuotaExceededError')
  }
  assert.throws(() => deleteProject(original), /full/)
  assert.equal(current().workspace, original)
  localStorage.setItem = write
  deleteProject(original)
  assert.equal(projectList().length, 1)
  assert.notEqual(current().workspace, original)
  assert.equal(records.has(original), false)
})
