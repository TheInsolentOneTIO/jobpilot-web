import assert from 'node:assert/strict'
import test from 'node:test'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {createServer} from 'vite'
import {collectUpdates} from '../src/updateNotes.js'

test('collects new files by date and commit time; local entries have no invented SHA', () => {
  const files = {
    './updates/2026-11-22-2000-abc1234.md': '# Первый коммит',
    './updates/2026-11-29-local.md': '# Местное обновление',
    './updates/2026-11-22-2100-def2345.md': '# Второй коммит',
    './updates/without-date.md': 'Текст без заголовка.',
  }
  const entries = collectUpdates(files)
  assert.deepEqual(entries.map(entry => entry.id), [
    '2026-11-29-local', '2026-11-22-2100-def2345', '2026-11-22-2000-abc1234', 'without-date',
  ])
  assert.equal(entries[0].commit, '')
  assert.equal(entries[1].commit, 'def2345')
  assert.equal(entries[3].date, '')
  assert.equal(entries[3].blocks[0].text, 'Текст без заголовка.')
})

test('reads headings, paragraphs and flat lists from a Markdown file saved on Windows', () => {
  const [entry] = collectUpdates({'./updates/2026-11-29-note.md': [
    '\uFEFF# Заголовок', '', 'Один', 'абзац.', '', '## Изменения', '', '- Первый', '  на двух строках',
    '* Второй', '', '### Порядок', '3. Третий', '4) Четвёртый',
  ].join('\r\n')})
  assert.equal(entry.title, 'Заголовок')
  assert.deepEqual(entry.blocks, [
    {type: 'paragraph', text: 'Один абзац.'}, {type: 'heading', level: 2, text: 'Изменения'},
    {type: 'ul', items: ['Первый на двух строках', 'Второй']}, {type: 'heading', level: 3, text: 'Порядок'},
    {type: 'ol', start: 3, items: ['Третий', 'Четвёртый']},
  ])
})

test('Markdown markup cannot create scripts, images or executable links', async t => {
  const server = await createServer({server: {middlewareMode: true}, logLevel: 'error'})
  t.after(() => server.close())
  const {UpdateBody} = await server.ssrLoadModule('/src/UpdateJournal.jsx')
  const [entry] = collectUpdates({'note.md': [
    '# Пример', '## <img src=x onerror=alert(1)>', '- [ссылка](javascript:alert(1))',
    '', '<script>alert(1)</script>',
  ].join('\n')})
  const html = renderToStaticMarkup(createElement(UpdateBody, {blocks: entry.blocks}))
  assert.ok(html.includes('<h4>&lt;img'))
  assert.ok(html.includes('<ul><li>[ссылка](javascript:alert(1))</li></ul>'))
  assert.ok(html.includes('&lt;script&gt;'))
  assert.doesNotMatch(html, /<(?:script|a|img)\b/i)
})
