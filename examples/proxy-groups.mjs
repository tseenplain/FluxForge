// Run from the project root with: node examples/proxy-groups.mjs
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { step, link, restore, storageKey } from '../src/model.ts'
import { simulate } from '../src/simulate.ts'

const nodes = []
function add(kind, id, name, keywords) {
  const i = nodes.length
  const node = step(kind, id, { x: (i % 4) * 332, y: Math.floor(i / 4) * 295 })
  if (name) node.data.name = name
  if (kind === 'group') {
    node.data.option = id === 'pick' ? '手动选择' : '自动测速'
    if (keywords) Object.assign(node.data.group, { scope: '名称匹配', keywords })
    if (id === 'pick') node.data.group.scope = '仅上游组'
  }
  nodes.push(node)
}
add('input', 'input', '示例订阅')
add('dedupe', 'dedupe')
add('group', 'hk', '香港节点', '香港, HK, Hong Kong')
add('group', 'jp', '日本节点', '日本, JP, Tokyo')
add('group', 'us', '美国节点', '美国, US, Los Angeles')
add('group', 'auto', '自动选择')
add('group', 'pick', '节点选择')
add('output', 'output')
const edges = nodes.slice(1).map((node, i) => link(nodes[i].id, node.id))
const draft = restore(JSON.stringify({title: '多代理组示例', nodes, edges}))
const result = simulate(restore(JSON.stringify(draft))).get('output')
assert.equal(result.issue, '')
assert.equal(result.after.length, 24)
assert.deepEqual(result.groups.map(g => g.members.length), [4, 4, 4, 24, 0])
assert.deepEqual(result.groups.at(-1).children, ['香港节点', '日本节点', '美国节点', '自动选择'])

// An independent origin keeps the demo draft separate from the standard editor.
const server = await createServer({
  cacheDir: 'node_modules/.vite-groups-demo',
  server: { host: '127.0.0.1', port: 4186, strictPort: true, watch: null, hmr: false },
  plugins: [{
    name: 'fluxforge-proxy-group-example',
    transformIndexHtml(html) {
      return {
        html: html.replace('FluxForge · 工作流编辑器', 'FluxForge · 多代理组示例'),
        tags: [{
          tag: 'script',
          injectTo: 'head-prepend',
          children: `const key = ${JSON.stringify(storageKey)}
            if (localStorage.getItem(key) === null) localStorage.setItem(key, ${JSON.stringify(JSON.stringify(draft))})`,
        }],
      }
    },
  }],
})
await server.listen()
server.printUrls()
