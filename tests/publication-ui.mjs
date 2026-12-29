import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const dir = await mkdtemp(join(tmpdir(), 'ff-publish-'))
const bin = join(dir, 'publisher.exe')
const addr = '127.0.0.1:15297'
const origin = 'http://127.0.0.1:15173'
const frontend = await createServer({
  server: {
    host: '127.0.0.1',
    port: 15173,
    strictPort: true,
    proxy: { '/api/v1/': { target: 'http://' + addr } },
  },
})
let child, browser
async function stop() {
  if (child && child.exitCode === null && !child.signalCode) {
    const done = once(child, 'exit')
    child.kill()
    await done
  }
}
async function start() {
  child = spawn(bin, [], {
    cwd: 'server',
    windowsHide: true,
    env: {
      ...process.env,
      FLUXFORGE_LISTEN_ADDR: addr,
      FLUXFORGE_ALLOWED_ORIGINS: origin,
      FLUXFORGE_DATA_DIR: join(dir, 'data'),
      FLUXFORGE_WEB_ROOT: '',
    },
  })
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw Error('测试后端退出')
    try {
      if ((await fetch('http://' + addr + '/healthz')).ok) return
    } catch {}
    await wait(100)
  }
  throw Error('测试后端启动超时')
}
try {
  execFileSync('go', ['build', '-o', bin, '.'], { cwd: 'server', windowsHide: true })
  await start()
  await frontend.listen()
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge', headless: true })
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } })
  page.setDefaultTimeout(12000)
  const btn = (name) => page.getByRole('button', { name, exact: true }).first().click()
  await page.goto(origin)
  await btn('订阅发布')
  const panel = page.locator('.publications')
  await panel.getByText(/示例节点无法发布/).waitFor()
  await btn('关闭订阅发布')
  await page.locator('.react-flow__node[data-id="input"]').click()
  await page.getByLabel('数据源').selectOption('节点文本')
  await page.locator('.source textarea').fill('trojan://synthetic@one.example.com:443#Alpha')
  await btn('导入')
  await btn('编辑节点 Alpha').then(() => btn('取消'))
  await btn('订阅发布')
  await btn('发布订阅')
  const link = panel.getByLabel('固定订阅链接')
  const url = await link.inputValue()
  assert.ok(url.startsWith(origin + '/api/v1/sub/'))
  const read = async () => await (await fetch(url)).text()
  assert.match(await read(), /Alpha/)
  await btn('订阅二维码')
  await panel.locator('.pubQr svg').waitFor()
  await page.screenshot({ path: '.test-results/publications.png' })
  await btn('关闭订阅发布')
  await btn('编辑节点 Alpha')
  await page.locator('.previewEditor').getByLabel('节点名称').fill('Edited')
  await btn('应用修改')
  assert.doesNotMatch(await read(), /Edited/)
  await btn('订阅发布')
  await btn('更新发布')
  await panel.getByText(/原链接保持不变/).waitFor()
  assert.equal(await link.inputValue(), url)
  await stop()
  await start()
  assert.match(await read(), /Edited/)
  await page.reload()
  await btn('订阅发布')
  await link.waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await btn('撤销订阅')
  await btn('确认撤销')
  await panel.getByText(/旧链接已失效/).waitFor()
  assert.equal((await fetch(url)).status, 404)
  await btn('关闭订阅发布')
  await page.setViewportSize({ width: 1366, height: 900 })
  const file = page.locator('.filePreview pre')
  for (const keep of [false, true]) {
    await btn('导入工作流')
    await btn('配置输入')
    await page.locator('.importWorkflowDialog textarea').fill(`mixed-port: 8899
dns:
  enable: true
  listen: 0.0.0.0:53
  nameserver: ['https://dns.example.test/dns-query#Exit']
proxies:
  - {name: Exit, type: http, server: one.example.com, port: 80}`)
    await btn('识别配置')
    const checkbox = page.getByRole('checkbox', { name: '保留原配置的 DNS 设置' })
    assert.equal(await checkbox.isChecked(), false)
    if (keep) {
      await checkbox.check()
      await page
        .locator('.importSummary')
        .getByText(/dns.listen/)
        .waitFor()
      await page.screenshot({ path: '.test-results/keep-dns.png' })
    }
    await btn('创建工作流')
    await page.locator('.importWorkflowDialog').waitFor({ state: 'detached' })
    const dnsCard = page.locator('.react-flow__node[data-id="dns"]')
    assert.equal(await dnsCard.count(), keep ? 1 : 0)
    if (keep) {
      await dnsCard.click()
      const dns = page.locator('.dnsView')
      await dns.locator('code').filter({ hasText: 'dns.example.test' }).waitFor()
      await btn('配置片段')
      assert.match(await dns.locator('pre').textContent(), /nameserver:/)
      await btn('返回概览')
      await page.getByLabel('DNS 解析').selectOption('停用')
      await dns.getByText('此单元已停用').waitFor()
      assert.equal(await dns.locator('code').count(), 0)
      await page.getByLabel('DNS 解析').selectOption('沿用原配置')
      await page.locator('.importedDns summary').click()
      assert.match(await page.locator('.importedDns pre').textContent(), /dns.example.test/)
      await page.screenshot({ path: '.test-results/imported-dns-card.png' })
      await btn('输出文件')
      const mode = page.getByLabel('DNS 解析')
      await mode.selectOption('停用')
      assert.doesNotMatch(await file.textContent(), /dns.example.test/)
      await mode.selectOption('启用')
      await page.getByLabel('DNS 服务器').fill('9.9.9.9')
      assert.match(await file.textContent(), /9\.9\.9\.9/)
      await mode.selectOption('沿用原配置')
      await btn('关闭属性')
    }
    await btn('输出文件')
    assert.equal((await file.textContent()).includes('dns.example.test'), keep)
    assert.doesNotMatch(await file.textContent(), /mixed-port|listen:/)
    await btn('手动保存 (Ctrl S)')
    await page.getByText('已保存工程和数据源到当前浏览器').waitFor()
    await page.reload()
    await btn('输出文件')
    assert.equal((await file.textContent()).includes('dns.example.test'), keep)
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /dns.example.test/)
  }
  await btn('订阅发布')
  await btn('发布订阅')
  const published = await link.inputValue()
  assert.match(await (await fetch(published)).text(), /dns.example.test/)
  await btn('关闭订阅发布')
  await page.locator('.react-flow__node[data-id="output"]').click()
  await page.getByLabel('目标格式').selectOption('Sing-box')
  await page.locator('.filePreview .dnsNotice').filter({ hasText: '跨格式跳过 DNS' }).waitFor()
  assert.equal(JSON.parse(await file.textContent()).dns, undefined)
  await btn('DNS 预览')
  await page.locator('.dnsView .dnsNotice').filter({ hasText: '跨格式跳过 DNS' }).waitFor()
  console.log('PASS optional DNS, reload, private storage, publication, cross-format notices')
  for (const [name, count] of [
    ['高级配置', 8],
    ['简单配置', 3],
    ['空白工程', 0],
  ]) {
    await btn('切换工作流')
    await btn('新建工程')
    await page.getByLabel('工程名称').fill(name + '演示')
    await page.getByRole('radio', { name }).check()
    if (count === 8) await page.screenshot({ path: '.test-results/project-templates.png' })
    await btn('创建工程')
    await page
      .locator('button.title')
      .filter({ hasText: name + '演示' })
      .waitFor()
    await page.reload()
    await page
      .locator('button.title')
      .filter({ hasText: name + '演示' })
      .waitFor()
    assert.equal(await page.locator('.react-flow__node').count(), count)
    if (count === 8) {
      await page.locator('.react-flow__node[data-id="sing-box"]').waitFor()
      await page.waitForTimeout(450)
      await page.screenshot({ path: '.test-results/advanced-project.png' })
      assert.equal(await page.locator('.shortIssue').count(), 0)
      await btn('关系预览')
      await page.locator('.paths').getByText('亚洲优选', { exact: true }).first().waitFor()
      await btn('DNS 预览')
      const range = page.getByLabel('DNS 预览范围')
      await range.selectOption('sing-box')
      await page.locator('.dnsOverview code').filter({ hasText: '1.1.1.1' }).waitFor()
      await btn('配置片段')
      assert.equal(JSON.parse(await page.locator('.dnsView pre').textContent()).dns.servers.length, 2)
      await range.selectOption('output')
      assert.match(await page.locator('.dnsView pre').textContent(), /nameserver:/)
      await btn('返回概览')
      await page.locator('.react-flow__node[data-id="dns"]').click()
      await page.getByLabel('分域策略 · Mihomo').fill('+.example.com 9.9.9.9')
      await page.locator('.dnsOverview code').filter({ hasText: '9.9.9.9' }).waitFor()
      await page.screenshot({ path: '.test-results/dns-preview.png' })
      await page.setViewportSize({ width: 390, height: 844 })
      assert.ok(await page.locator('.dnsView').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await page.setViewportSize({ width: 1366, height: 900 })
    }
  }
  console.log('PASS DNS card controls and fresh advanced, simple and empty projects after reload')
  console.log(
    'PASS isolated Go + Vite + Edge: publish, QR, draft isolation, stable update, service restart, mobile, revoke',
  )
} finally {
  await browser?.close()
  await frontend.close()
  await stop()
  await rm(dir, { recursive: true, force: true, maxRetries: 3 })
}
