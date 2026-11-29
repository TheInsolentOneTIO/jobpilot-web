import assert from 'node:assert/strict'
import {after, before, test} from 'node:test'
import {cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright-core'
import {build, preview} from 'vite'

const frontend = fileURLToPath(new URL('../../', import.meta.url))
const cache = path.join(frontend, 'node_modules', '.cache')
const newEntry = '2099-12-31-build-check'
const newTitle = 'Проверка нового файла'
let fixture, server, browser, entries

before(async () => {
  // Compile a copy so the extra note never enters the working tree's updates or distribution.
  await mkdir(cache, {recursive: true})
  fixture = await mkdtemp(path.join(cache, 'journal-test-'))
  await cp(path.join(frontend, 'src'), path.join(fixture, 'src'), {recursive: true})
  await cp(path.join(frontend, 'index.html'), path.join(fixture, 'index.html'))
  const updates = path.join(fixture, 'src', 'updates')
  await writeFile(path.join(updates, newEntry + '.md'), [
    '# ' + newTitle, '', '## Подробности', '', '- Первое изменение', '- Второе изменение',
    '', '1. Первый шаг', '2. Второй шаг', '', '<em>Буквальный текст</em>',
  ].join('\n'))
  entries = new Map()
  for (const file of await readdir(updates)) {
    if (!file.endsWith('.md')) continue
    const source = await readFile(path.join(updates, file), 'utf8')
    const id = file.slice(0, -3)
    entries.set(id, source.trimStart().match(/^#\s+([^\r\n]+)/)?.[1].trim() ?? id)
  }
  const config = {root: fixture, configFile: path.join(frontend, 'vite.config.js'), logLevel: 'error'}
  await build(config)
  server = await preview({...config, preview: {host: '127.0.0.1', port: 0}})
  browser = await chromium.launch({channel: 'chrome'})
})

after(async () => {
  await browser?.close()
  await server?.close()
  if (fixture && path.dirname(fixture) === cache && path.basename(fixture).startsWith('journal-test-')) {
    await rm(fixture, {recursive: true, force: true})
  }
})

for (const [width, height] of [[375, 667], [390, 844], [1440, 900]]) {
  test(`the built journal discovers new Markdown and switches entries at ${width}px`, async t => {
    const mobile = width < 720
    const page = await browser.newPage({viewport: {width, height}, isMobile: mobile, hasTouch: mobile})
    t.after(() => page.close())
    await page.route(/^https:\/\/fonts\.(?:googleapis|gstatic)\.com\//, route => route.abort())
    const apiRequests = []
    page.on('request', req => { if (new URL(req.url()).pathname.startsWith('/api/')) apiRequests.push(req.url()) })
    await page.goto(server.resolvedUrls.local[0], {waitUntil: 'domcontentloaded'})
    const journal = page.getByRole('region', {name: 'Обновления', exact: true})
    const article = journal.getByRole('article')
    await article.getByRole('heading', {name: newTitle, exact: true}).waitFor()
    assert.equal(await article.getByRole('heading', {name: 'Подробности'}).count(), 1)
    assert.deepEqual(await article.locator('ul li').allTextContents(), ['Первое изменение', 'Второе изменение'])
    assert.deepEqual(await article.locator('ol li').allTextContents(), ['Первый шаг', 'Второй шаг'])
    assert.equal(await article.getByText('<em>Буквальный текст</em>', {exact: true}).count(), 1)
    assert.equal(await article.locator('em').count(), 0)
    if (mobile) {
      const select = journal.getByRole('combobox')
      assert.equal(await select.inputValue(), newEntry)
      assert.equal(await select.locator('option').count(), entries.size)
      for (const [id, title] of entries) {
        await select.selectOption(id)
        await article.getByRole('heading', {name: title, exact: true}).waitFor()
      }
    } else {
      const buttons = journal.getByRole('list', {name: 'Список обновлений'}).getByRole('button')
      assert.equal(await buttons.count(), entries.size)
      assert.deepEqual((await buttons.locator('span').allTextContents()).sort(), [...entries.values()].sort())
      for (const button of await buttons.all()) {
        const title = await button.locator('span').innerText()
        await button.focus()
        await page.keyboard.press('Enter')
        await article.getByRole('heading', {name: title, exact: true}).waitFor()
        assert.equal(await button.getAttribute('aria-pressed'), 'true')
      }
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert.deepEqual(apiRequests, [])
  })
}
