import assert from 'node:assert/strict'
import {after, before, test} from 'node:test'
import {chromium} from 'playwright-core'
import {readFile} from 'node:fs/promises'
import {createServer} from 'vite'

let browser, server, origin
before(async () => {
  server = await createServer({server: {host: '127.0.0.1', port: 0}, logLevel: 'error'})
  await server.listen()
  origin = server.resolvedUrls.local[0]
  browser = await chromium.launch({channel: 'chrome'})
})
after(async () => { await browser?.close(); await server?.close() })

const first = {
  id: '1', title: 'Первая вакансия', source: 'Работа России', company: 'Тест', city: 'Москва',
  url: 'https://trudvsem.ru/vacancy/card/123/1', salary_from: 37500, salary_to: '37500', currency: 'руб.',
  work_address: 'г Москва, улица Тестовая, 1',
  work_conditions: {duty: '<p>Первая строка</p><p>Вторая строка</p>', qualification: 'Допуск',
    experience_years: 0, schedule: 'По сменам', terms: 'Проезд оплачивается. '.repeat(200)},
}
const similar = {...first, id: '2', url: 'https://example.org/2'}
const second = {id: '3', title: 'Вторая вакансия', source: first.source, url: 'https://example.org/3'}
const third = {...second, id: '4', title: 'Третья вакансия', url: 'https://example.org/4',
  work_conditions: {schedule: 'Гибкий график'}}

test('a phone with no cache recovers after 503 and stops retrying on success or navigation', async t => {
  const page = await browser.newPage({viewport:{width:375,height:667},isMobile:true,hasTouch:true})
  t.after(()=>page.close())
  await page.clock.install()
  let calls = 0
  const snapshot = {mode:'sqlite',regions:['Москва'],updated_at:null}
  await page.route('**/api/vacancy-source',r=>r.fulfill({status:503}))
  await page.route('**/api/vacancies?**',r=>++calls === 2
    ? r.fulfill({json:{items:[first],has_more:false,snapshot,data_origin:'sqlite'}})
    : r.fulfill({status:503}))
  await page.goto(origin+'#feed',{waitUntil:'domcontentloaded'})
  await page.getByText(/Повторим загрузку автоматически/).waitFor()
  assert.equal(await page.locator('.card').count(),0)
  await page.clock.fastForward(7001)
  await page.getByRole('heading',{name:first.title}).waitFor()
  await page.clock.fastForward(30000)
  assert.equal(calls,2)
  await page.getByRole('button',{name:'Обновить'}).click()
  await page.getByText(/Повторим загрузку автоматически/).waitFor()
  await page.getByRole('button',{name:'Главная',exact:true}).click()
  await page.getByRole('heading',{name:'Обновления'}).waitFor()
  await page.clock.fastForward(30000)
  assert.equal(calls,3)
})

test('work inbox compares successful refreshes with identical filters and ignores the initial load', async t => {
  const page = await browser.newPage({viewport:{width:375,height:667}})
  t.after(()=>page.close())
  let items = [first]
  await page.route('**/api/vacancy-source',r=>r.fulfill({json:{mode:'api'}}))
  await page.route('**/api/vacancies?**',r=>r.fulfill({json:{items,has_more:false}}))
  await page.goto(origin+'#feed',{waitUntil:'domcontentloaded'})
  await page.locator('.card').waitFor()
  const ready = () => page.locator('.feed-refresh:enabled').waitFor()
  await ready()
  const messages = () => page.evaluate(()=>JSON.parse(localStorage.getItem('jobpilot.notifications')).items)
  assert.equal((await messages()).length,0)
  items = [first,second]
  for (let n=0;n<2;n++) {
    const response = page.waitForResponse('**/api/vacancies?**')
    await page.locator('.feed-refresh').click()
    await response
    await ready()
  }
  assert.equal((await messages()).length,1)
  await page.locator('.feed-filters').click()
  await page.getByLabel('Город',{exact:true}).fill('Москва')
  items = [third]
  await page.getByRole('button',{name:'Применить',exact:true}).click()
  await page.getByRole('heading',{name:third.title}).waitFor()
  await page.getByRole('button',{name:'Уведомления',exact:true}).click()
  const work = page.getByRole('region',{name:'Работа',exact:true})
  await work.getByText('Фильтры поиска изменены').waitFor()
  assert.match(await work.innerText(),/новые вакансии/)
  assert.equal(await work.locator('li').count(),2)
})

test('a SQLite snapshot keeps its date and cannot restore cards from the API cache', async t => {
  const page = await browser.newPage()
  t.after(()=>page.close())
  const snapshot = {mode:'sqlite',regions:['Москва','Московская область'],updated_at:Date.UTC(2020,0,1)}
  let local = false
  let pending
  await page.route('**/api/vacancy-source', r=>r.fulfill({json:local ? snapshot : {mode:'api'}}))
  await page.route('**/api/vacancies?**', r=>{
    if (local) { pending=r; return }
    return r.fulfill({json:{items:[first],source_total:1,has_more:false}})
  })
  await page.goto(origin+'#feed')
  await page.getByRole('heading',{name:first.title}).waitFor()
  await page.getByRole('button',{name:'Главная',exact:true}).click()
  local = true
  await page.getByRole('button',{name:'Лента',exact:true}).click()
  await page.getByText(/Локальная база.*2020/).waitFor()
  assert.equal(await page.locator('.card').count(),0)
  await pending.fulfill({json:{items:[second],source_total:1,has_more:false,snapshot,
    updated_at:snapshot.updated_at,data_origin:'sqlite'}})
  await page.getByRole('heading',{name:second.title}).waitFor()
  await page.getByRole('button',{name:'Главная',exact:true}).click()
  await page.getByRole('button',{name:'Лента',exact:true}).click()
  await page.getByText(/Из кеша.*2020/).waitFor()
  assert.equal(await page.locator('.card h2').textContent(),second.title)
  await pending.fulfill({status:503})
})

test('mobile research opt-in, enriched decision, revisions, independent JSONL and erase',async t=>{
  const page=await browser.newPage({viewport:{width:375,height:667},hasTouch:true,reducedMotion:'reduce'})
  t.after(()=>page.close())
  const job={...first,work_conditions:{}}
  await page.route('**/api/vacancies?**',r=>r.fulfill({json:{items:[job,job,second],source_total:3,has_more:false}}))
  const shift = ['Только дневная смена', 'По графику сменности']
  await page.route('**/api/vacancies/123/1',r=>r.fulfill({json:{...job,work_conditions:{duty:'Проверка деталей',experience_years:0,shift}}}))
  await page.goto(origin+'#feed',{waitUntil:'domcontentloaded'})
  await page.locator('.card').waitFor()
  await page.getByRole('button',{name:'Профиль',exact:true}).click()
  const panel=page.locator('details').filter({has:page.getByText('Исследовательский режим',{exact:true})})
  const open=()=>panel.locator('summary').click()
  const exportIds=new Set()
  async function download(label){
    const pending=page.waitForEvent('download')
    await panel.getByRole('button',{name:label}).click()
    const file=await pending
    const name=file.suggestedFilename()
    const match=/^prefora-job-(events|history)-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-([a-f0-9]{12})\.jsonl$/.exec(name)
    assert.ok(match,name)
    assert.equal(match[1],label==='Экспорт журнала JSONL'?'events':'history')
    assert.ok(!exportIds.has(match[2]))
    exportIds.add(match[2])
    const data=await readFile(await file.path(),'utf8')
    return data.trim()?data.trim().split('\n').map(line=>JSON.parse(line)):[]
  }
  await open()
  assert.deepEqual(await download('Экспорт журнала JSONL'),[])
  await panel.getByRole('checkbox').check()
  await page.getByRole('button',{name:'Лента',exact:true}).click()
  await page.getByRole('button',{name:'Подробнее о вакансии'}).click()
  await page.getByText('Проверка деталей',{exact:true}).waitFor()
  assert.match(await page.locator('.card-facts').innerText(), /Только дневная смена\s+По графику сменности/)
  await touchSwipe(page,page.locator('.card'))
  await page.getByRole('heading',{name:second.title}).waitFor()
  await page.getByRole('button',{name:'В понравившиеся',exact:true}).click()
  await page.getByRole('button',{name:'История',exact:true}).click()
  await page.getByRole('button',{name:'В понравившиеся',exact:true}).click()
  await page.getByRole('button',{name:'Понравившиеся',exact:true}).click()
  await page.getByRole('button',{name:'Удалить из понравившихся: '+first.title}).click()
  await page.getByRole('button',{name:'Профиль',exact:true}).click()
  await page.reload({waitUntil:'domcontentloaded'})
  await open()
  await panel.getByText('Решений: 2 · Нравится: 1 · Пропущено: 1').waitFor()
  const rows=await download('Экспорт журнала JSONL')
  assert.deepEqual(rows.map(r=>r.type),['impression','details_open','skip','impression','like','restore','remove'])
  assert.equal(new Set(rows.map(r=>r.event_id)).size,7)
  assert.equal(new Set(rows.map(r=>r.participant_id)).size,1)
  assert.equal(new Set(rows.filter(r=>r.vacancy_id===job.id).map(r=>r.impression_id)).size,1)
  assert.deepEqual([rows[2].vacancy.duty,rows[2].vacancy.experience,rows[4].position],['Проверка деталей',0,2])
  assert.equal(rows[0].vacancy.shift,null)
  assert.deepEqual(rows[2].vacancy.shift,shift)
  assert.deepEqual(rows.find(r=>r.type==='restore').vacancy.shift,shift)
  const history=await download('Экспорт истории JSONL')
  assert.deepEqual(history.find(r=>r.vacancy_id===job.id).vacancy.shift,shift)
  assert.ok(history.length===2 && history.every(r=>r.origin==='legacy_history' && r.reaction==='liked'))
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await panel.getByRole('checkbox').uncheck()
  page.once('dialog',d=>d.accept())
  await panel.getByRole('button',{name:'Очистить исследовательские данные'}).click()
  await panel.getByText('Решений: 0 · Нравится: 0 · Пропущено: 0').waitFor()
  assert.deepEqual(await download('Экспорт журнала JSONL'),[])
  assert.deepEqual(await download('Экспорт истории JSONL'),history)
})

async function touchSwipe(page, card) {
  const session = await page.context().newCDPSession(page)
  const {x, y, width} = await card.boundingBox()
  const start = x + width / 2
  await session.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [{x: start, y: y + 20}]})
  for (const delta of [15, 45, 75, 100]) {
    await session.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: [{x: start - delta, y: y + 20}]})
  }
  await session.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []})
  await session.detach()
}

test('mobile feed renders cached unseen cards, keeps a drag during refresh and records one impression', async t => {
  const page = await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true,reducedMotion:'reduce'})
  t.after(()=>page.close())
  await page.route(/fonts\.(googleapis|gstatic)\.com/,r=>r.abort())
  await page.addInitScript(()=>localStorage.setItem('jobpilot.research',JSON.stringify({participant:'cache-test',enabled:true})))
  let pending
  let online = true
  const updated = Date.now() - 20 * 60 * 1000
  await page.route('**/api/vacancies?**', route=>{
    if (!online) {pending = route; return}
    return route.fulfill({json:{items:[first,second,third],source_total:3,has_more:false,data_origin:'fresh',updated_at:updated}})
  })
  await page.goto(origin+'#feed',{waitUntil:'domcontentloaded'})
  const heading = page.locator('.card h2')
  const research = () => page.evaluate(async()=> (await import('/src/research.js')).events())
  await page.getByRole('heading',{name:first.title,exact:true}).waitFor()
  assert.equal(await page.getByText('Из кеша',{exact:false}).count(),0)
  await page.getByRole('button',{name:'Пропустить',exact:true}).click()
  await page.getByRole('heading',{name:second.title,exact:true}).waitFor()
  await page.getByRole('button',{name:'Главная',exact:true}).click()
  online = false
  const cachedTimings = []
  for (let i=0; i<3; i++) {
    await page.evaluate(()=>{
      window.cacheStart=performance.now()
      location.hash='feed'
    })
    await page.waitForFunction(()=>document.querySelector('.feed-cache-note')?.textContent.includes('Из кеша'))
    cachedTimings.push(await page.evaluate(()=>performance.now()-window.cacheStart))
    assert.equal(await heading.textContent(),second.title)
    if (i < 2) await page.getByRole('button',{name:'Главная',exact:true}).click()
  }
  console.log('cache card visible ms:',cachedTimings.map(x=>Math.round(x)).join(', '))
  await page.getByText('Источник вакансий отвечает дольше обычного',{exact:true}).waitFor({timeout:6000})
  const before=(await research()).filter(row=>row.type==='impression' && row.vacancy_id===second.id).length
  const box=await page.locator('.card').boundingBox()
  await page.mouse.move(box.x+box.width/2,box.y+22)
  await page.mouse.down()
  await page.mouse.move(box.x+box.width/2-28,box.y+22,{steps:3})
  await page.locator('.card.dragging').waitFor()
  await pending.fulfill({json:{items:[{...second,title:'Новое название'},third,first],source_total:3,has_more:false,data_origin:'fresh',updated_at:Date.now()}})
  await page.getByText('Источник вакансий отвечает дольше обычного',{exact:true}).waitFor({state:'hidden'})
  assert.equal(await heading.textContent(),second.title)
  assert.equal(await page.locator('.card.dragging').count(),1)
  assert.equal((await research()).filter(row=>row.type==='impression' && row.vacancy_id===second.id).length,before)
  await page.mouse.move(box.x+box.width/2-100,box.y+22,{steps:3})
  await page.mouse.up()
  await page.getByRole('heading',{name:third.title,exact:true}).waitFor()
  await page.waitForFunction(async id=>{
    const {events}=await import('/src/research.js')
    return (await events()).some(row=>row.type==='skip' && row.vacancy_id===id)
  },second.id)
  assert.ok((await research()).some(row=>row.type==='skip' && row.vacancy_id===second.id && row.data_origin==='cache'))
  await page.getByRole('button',{name:'Главная',exact:true}).click()
  const offlineRequest=page.waitForRequest('**/api/vacancies?**')
  await page.getByRole('button',{name:'Лента',exact:true}).click()
  await offlineRequest
  await page.getByRole('heading',{name:third.title,exact:true}).waitFor()
  await pending.fulfill({status:504})
  await page.getByRole('button',{name:'Повторить загрузку'}).waitFor()
  assert.equal(await heading.textContent(),third.title)

  await page.getByRole('button',{name:'Главная',exact:true}).click()
  await page.evaluate(()=>localStorage.setItem('jobpilot.profile',JSON.stringify({city:'Томск'})))
  await page.reload({waitUntil:'domcontentloaded'})
  const filtered=page.waitForRequest(req=>new URL(req.url()).searchParams.get('city')==='Томск')
  await page.getByRole('button',{name:'Лента',exact:true}).click()
  await filtered
  await page.getByText('Ищем актуальные вакансии…').waitFor()
  assert.equal(await heading.count(),0)
  await pending.fulfill({status:504})
  await page.getByRole('button',{name:'Повторить загрузку'}).waitFor()

  await page.evaluate(()=>localStorage.removeItem('jobpilot.profile'))
  await page.clock.setFixedTime(Date.now()+25*60*60*1000)
  await page.reload({waitUntil:'domcontentloaded'})
  await page.getByText('Ищем актуальные вакансии…').waitFor()
  assert.equal(await heading.count(),0)
})

for (const [width, height] of [[375, 667], [390, 844], [1440, 900]]) {
  test(`disclosure, stack and decisions at ${width}px`, async t => {
    const mobile = width < 720
    const context = await browser.newContext({viewport: {width, height}, isMobile: mobile, hasTouch: mobile,
      reducedMotion: width === 390 ? 'reduce' : 'no-preference'})
    t.after(() => context.close())
    const page = await context.newPage()
    let requests = 0
    const extraCard = {...second, id: '5', title: 'Ещё одна вакансия', url: 'https://example.org/5',
      work_conditions: {schedule: 'Сменная работа', shift: ['По графику сменности', 'Только дневная смена'],
        employment: 'Полная занятость', experience_years: 2}}
    await page.route('**/api/vacancies?**', route => {
      requests++
      return route.fulfill({json: {items: [first, similar, extraCard, second, third], source_total: 5, matched_total: 5, has_more:false}})
    })
    await page.goto(origin + '#feed', {waitUntil: 'domcontentloaded'})
    const toggle = page.getByRole('button', {name: 'Подробнее о вакансии'})
    const skip = page.getByRole('button', {name: 'Пропустить', exact: true})
    const like = page.getByRole('button', {name: 'В понравившиеся', exact: true})
    await page.getByRole('heading', {name: first.title}).waitFor()
    assert.deepEqual(await page.locator('.card-back').allTextContents(), ['', '', ''])
    assert.equal(await page.getByText(second.title).count(), 0)
    assert.equal((await page.locator('.card-salary').innerText()).replace(/\s/g, ''), '37500₽')
    const card = page.locator('.card')
    const cardHeight = (await card.boundingBox()).height
    const pageTop = element => element.evaluate(el => el.getBoundingClientRect().top + scrollY)
    const initialY = await pageTop(skip)
    assert.ok(await toggle.evaluate(el => el.closest('article.card') !== null))
    assert.ok(await card.evaluate(el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth))
    await toggle.click()
    const details = page.getByRole('region', {name: 'Подробности вакансии'})
    assert.equal(await details.locator(':scope > :first-child').getAttribute('href'), first.url)
    assert.match(await details.innerText(), /улица Тестовая/)
    assert.match(await details.innerText(), /Первая строка\s+Вторая строка/)
    assert.match(await details.innerText(), /Без опыта/)
    assert.ok(await details.evaluate(el => el.scrollHeight <= el.clientHeight))
    assert.ok((await card.boundingBox()).height > cardHeight)
    assert.ok(await pageTop(skip) > initialY)
    assert.equal(await pageTop(skip),await pageTop(like))
    assert.ok(await pageTop(details) + (await details.boundingBox()).height <= await pageTop(skip))
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth))
    await toggle.click()
    assert.equal(await details.count(), 0)
    assert.equal(await pageTop(skip),initialY)
    await toggle.click()
    if (mobile) await touchSwipe(page, page.locator('.card'))
    else {
      await like.evaluate(el => { el.click(); el.click() })
      assert.equal(await page.locator('.card.exiting').count(), 1)
    }
    await page.getByRole('heading', {name: extraCard.title}).waitFor()
    const facts = page.locator('.card-facts')
    assert.deepEqual(await facts.locator('dd').allTextContents(),
      ['Сменная работа','Не указан','Полная занятость','2 года','По графику сменности\nТолько дневная смена'])
    assert.ok(await card.evaluate(el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth))
    assert.doesNotMatch(await card.innerText(), /5\/2|2\/2/)
    assert.equal(await page.locator('.card-back').count(), 2)
    await skip.click()
    await page.getByRole('heading', {name: second.title}).waitFor()
    assert.equal(await page.locator('.card-back').count(), 1)
    assert.equal(await facts.locator('dd.unspecified').count(),4)
    assert.equal(await facts.getByText('Смена',{exact:true}).count(),0)
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    await toggle.click()
    assert.equal(await details.locator('a').getAttribute('href'), second.url)
    assert.match(await details.innerText(), /Дополнительных сведений в ответе нет/)
    assert.ok(await pageTop(details) < await pageTop(skip))
    await skip.click()
    await page.getByRole('heading', {name: third.title}).waitFor()
    assert.equal(await page.locator('.card-back').count(), 0)
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    await toggle.click()
    assert.deepEqual(await details.locator('dd').allTextContents(), ['Гибкий график'])
    await like.click()
    await page.getByText('Все найденные вакансии просмотрены').waitFor()
    assert.equal(await toggle.count(), 0)
    const reactions = await page.evaluate(() => JSON.parse(localStorage.getItem('jobpilot.history')).map(x => x.reaction))
    assert.deepEqual(reactions, ['liked', 'skipped', 'skipped', mobile ? 'skipped' : 'liked'])
    await page.getByRole('button', {name: 'История', exact: true}).click()
    const historyEntry = page.locator('.history article').first()
    assert.equal(await historyEntry.locator('.history-tags li').innerText(), 'Гибкий график')
    assert.ok((await historyEntry.locator('.reaction').boundingBox()).width < (await historyEntry.boundingBox()).width / 2)
    assert.equal(requests, 1)
  })
}

test('loads missing details once on demand and keeps the original accessible on timeout', async t => {
  const context = await browser.newContext({viewport: {width: 375, height: 480}, reducedMotion: 'reduce'})
  t.after(() => context.close())
  const page = await context.newPage()
  const brief = {...second, id: 'trudvsem-3', url: 'https://trudvsem.ru/vacancy/card/123/3',
    work_conditions: {experience_years: 0, education: 'Высшее', employment: 'Дистанционная работа'}}
  const last = {...third, id: 'trudvsem-4', url: 'https://trudvsem.ru/vacancy/card/123/4', work_addresses: ['Адрес из списка']}
  await page.route('**/api/vacancies?**', r => r.fulfill({json: {items: [brief, last], source_total: 2, matched_total: 2, has_more:false}}))
  let calls = 0
  await page.route('**/api/vacancies/123/*', r => {
    calls++
    return r.request().url().endsWith('/3') ? r.fulfill({json: {...brief, work_addresses: ['Первый адрес', 'Второй адрес'],
      work_conditions: {duty: '<ul><li>Подготовка договоров</li><li>Проверка отчётов</li></ul>', schedule: 'По сменам',
        education: '   ', experience_years: null}}})
      : r.fulfill({status: 504, json: {detail: 'Timeout'}})
  })
  await page.goto(origin + '#feed', {waitUntil: 'domcontentloaded'})
  const toggle = page.getByRole('button', {name: 'Подробнее о вакансии'})
  await toggle.waitFor()
  assert.equal(calls, 0)
  assert.deepEqual(await page.locator('.card-facts dd').allTextContents(),
    ['Не указан','Удалённо','Не указана','Без опыта'])
  await toggle.click()
  const details = page.getByRole('region', {name: 'Подробности вакансии'})
  await details.getByText('Должностные обязанности', {exact: true}).waitFor()
  assert.match(await details.innerText(), /• Подготовка договоров\s+• Проверка отчётов/)
  assert.match(await details.innerText(), /Первый адрес\s+Второй адрес/)
  assert.match(await details.innerText(), /Без опыта/)
  assert.match(await details.innerText(), /Высшее/)
  assert.equal(await details.locator(':scope > :first-child').getAttribute('href'), brief.url)
  await toggle.click()
  await toggle.click()
  assert.equal(calls, 1)
  await page.getByRole('button', {name: 'Пропустить', exact: true}).click()
  await toggle.click()
  await details.getByRole('status').filter({hasText: 'Не удалось'}).waitFor()
  assert.equal(await details.locator('a').getAttribute('href'), last.url)
  assert.match(await details.innerText(), /Гибкий график/)
  assert.match(await details.innerText(), /Адрес из списка/)
  await page.getByRole('button', {name: 'История', exact: true}).click()
  assert.deepEqual(await page.locator('.history-tags li').allTextContents(), ['По сменам', 'Дистанционная работа'])
  assert.equal(calls, 2)
})

test('renders the Abakan teacher list fields immediately and omits absent fields', async t => {
  const page = await browser.newPage()
  t.after(() => page.close())
  const job = {...first, title: 'Преподаватель английского языка', company: 'Языковая школа Окей',
    city: 'Абакан', work_address: null,
    work_conditions: {duty: 'Уроки в школе и онлайн', requirements: 'Английский В2',
      qualification: '<p>Условия: Работа в школе и онлайн</p>', schedule: 'Полный рабочий день',
      required_education: 'Не указано', experience_years: 0}}
  let detailCalls = 0
  await page.route('**/api/vacancies/*/*', route => { detailCalls++; return route.fulfill({status: 504}) })
  await page.route('**/api/vacancies?**', route => route.fulfill({json: {items: [job], source_total: 1, has_more:false}}))
  await page.goto(origin + '#feed', {waitUntil: 'domcontentloaded'})
  await page.getByRole('button', {name: 'Подробнее о вакансии'}).click()
  const panel = page.getByRole('region', {name: 'Подробности вакансии'})
  const sections = await panel.locator('dl > div').evaluateAll(rows => Object.fromEntries(
    rows.map(row => [row.querySelector('dt').textContent, row.querySelector('dd').textContent])))
  assert.deepEqual(sections, {'Должностные обязанности': 'Уроки в школе и онлайн', 'Место работы': 'Абакан',
    'Требования': 'Английский В2', 'Условия': 'Работа в школе и онлайн', 'График': 'Полный рабочий день', 'Опыт': 'Без опыта'})
  assert.equal(detailCalls, 0)
})

test('a stalled detail request with no list fields leaves the original link and one explanation', async t => {
  const page = await browser.newPage()
  t.after(() => page.close())
  const brief = {id: 'trudvsem-3', title: 'Вакансия', url: 'https://trudvsem.ru/vacancy/card/123/3'}
  await page.route('**/api/vacancies?**', route => route.fulfill({json: {items: [brief], source_total: 1, has_more:false}}))
  await page.route('**/api/vacancies/123/3', () => {}) // Leave the request pending until the browser deadline.
  await page.goto(origin + '#feed', {waitUntil: 'domcontentloaded'})
  const toggle = page.getByRole('button', {name: 'Подробнее о вакансии'})
  await toggle.waitFor()
  await page.clock.install()
  const requested = page.waitForRequest('**/api/vacancies/123/3')
  await toggle.click()
  await requested
  await page.clock.fastForward(30_001)
  await page.getByRole('status').filter({hasText: 'Загружаем'}).waitFor()
  await page.clock.fastForward(10_000)
  const details = page.getByRole('region', {name: 'Подробности вакансии'})
  await details.getByRole('status').filter({hasText: 'Не удалось'}).waitFor()
  assert.equal(await details.locator('p').count(), 1)
  assert.equal(await details.locator('dl').count(), 0)
  assert.equal(await details.getByRole('link').getAttribute('href'), brief.url)
})

test('the feed waits for the final page and explains an exhausted search below target depth', async t => {
  const page = await browser.newPage({viewport:{width:390,height:844}})
  t.after(()=>page.close())
  await page.route(/fonts\.(googleapis|gstatic)\.com/,route=>route.abort())
  let finish
  const pending = new Promise(resolve => { finish = resolve })
  await page.route('**/api/vacancies?**', async route => {
    const first = new URL(route.request().url()).searchParams.get('page') === '0'
    if (!first) await pending
    return route.fulfill({json:{items:[],source_total:first?15:5,checked_total:first?15:5,
      matched_total:0,available_total:20,has_more:first}})
  })
  const secondPage = page.waitForRequest(req => new URL(req.url()).searchParams.get('page') === '1')
  await page.goto(origin+'#feed',{waitUntil:'domcontentloaded'})
  await secondPage
  assert.equal(await page.getByRole('heading',{name:'Нет вакансий по вашим фильтрам'}).count(),0)
  await page.locator('.loading-state').waitFor()
  finish()
  await page.getByRole('heading',{name:'Нет вакансий по вашим фильтрам'}).waitFor()
  assert.match(await page.locator('.empty p').innerText(),/Всего по запросу: 20.*Проверено вакансий: 20 из 100.*Совпадений: 0/)
})

test('a stalled second page preserves the next card and resumes only on manual retry', async t => {
  const context = await browser.newContext({reducedMotion: 'reduce'})
  t.after(() => context.close())
  const page = await context.newPage()
  await page.clock.install()
  const pages = []
  await page.route('**/api/vacancies?**', route => {
    const index = Number(new URL(route.request().url()).searchParams.get('page'))
    pages.push(index)
    if (index === 0) return route.fulfill({json: {items: [first, second], source_total: 50}})
    if (pages.length === 2) return // Keep page 1 pending until the client deadline.
    return route.fulfill({json: {items: [first, third], source_total: 2, has_more:false}})
  })
  const pending = page.waitForRequest(req => new URL(req.url()).searchParams.get('page') === '1')
  await page.goto(origin + '#feed', {waitUntil: 'domcontentloaded'})
  await pending
  const skip = page.getByRole('button', {name: 'Пропустить', exact: true})
  await skip.click()
  await page.getByRole('heading', {name: second.title}).waitFor()
  await page.clock.fastForward(40_001)
  await page.getByText('Часть вакансий не загрузилась.').waitFor()
  assert.equal(await page.locator('.card h2').textContent(), second.title)
  assert.deepEqual(pages, [0, 1])
  await page.getByRole('button', {name: 'Повторить загрузку'}).click()
  await page.getByText('Загружаем ещё вакансии…').waitFor({state: 'hidden'})
  await skip.click()
  await page.getByRole('heading', {name: third.title}).waitFor()
  assert.deepEqual(pages, [0, 1, 1])
})

for (const [width, height] of [[375, 667], [390, 844], [1440, 900]]) {
  test(`home, navigation and filter drawer at ${width}px`, async t => {
    const page = await browser.newPage({viewport: {width, height}, hasTouch: width < 720, reducedMotion: 'reduce'})
    t.after(() => page.close())
    const calls = []
    await page.route('**/api/vacancies?**', route => {
      calls.push(new URL(route.request().url()).searchParams)
      return route.fulfill({json: {items: [], source_total: 1, matched_total: 0, has_more:false}})
    })
    await page.goto(origin, {waitUntil: 'domcontentloaded'})
    await page.getByRole('heading', {name: 'Обновления'}).waitFor()
    await page.getByRole('heading', {name: 'Планы развития'}).waitFor()
    assert.equal(await page.title(), 'Prefora Job')
    await page.getByRole('heading', {name:'Поиск вакансий с Prefora Job'}).waitFor()
    assert.equal(calls.length, 0)
    const nav = page.locator(width < 720 ? '.mobile' : 'aside')
    assert.deepEqual(await nav.locator(':scope > button').allTextContents(),
      ['Главная', 'Лента', width < 720 ? 'Избранное' : 'Понравившиеся', 'История', 'Уведомления', 'Профиль'])
    await page.getByRole('button', {name: 'Перейти к ленте'}).click()
    await page.getByText('Нет вакансий по вашим фильтрам').waitFor()
    const filterButton = page.getByRole('button', {name: /^Фильтры/})
    await filterButton.click()
    const dialog = page.getByRole('dialog', {name: 'Фильтры'})
    await dialog.waitFor()
    const box = await dialog.boundingBox()
    const apply = await dialog.getByRole('button', {name: 'Применить'}).boundingBox()
    assert.ok(box.x >= -1 && box.y >= -1 && box.x + box.width <= width + 1)
    assert.ok(apply.y + apply.height <= height + 1)
    if (width === 1440) assert.ok(box.x >= width / 2)
    else assert.ok(box.width >= width * .95)
    await dialog.getByLabel('Город', {exact: true}).fill('Москва')
    await page.keyboard.press('Escape')
    await dialog.waitFor({state: 'hidden'})
    assert.ok(await filterButton.evaluate(el => el === document.activeElement))
    await filterButton.click()
    assert.equal(await dialog.getByLabel('Город', {exact: true}).inputValue(), '')
    await dialog.getByRole('button', {name: 'Закрыть фильтры'}).click()
    assert.equal(calls.length, 1)
    for (const [tab, heading] of [['История', 'История'], ['Понравившиеся', 'Понравившиеся'],
      ['Профиль', 'Личный профиль'], ['Уведомления', 'Уведомления'], ['Главная', 'Обновления']]) {
      await nav.getByRole('button', {name: tab, exact: true}).click()
      await page.getByRole('heading', {name: heading, exact: true}).waitFor()
      assert.equal(await nav.getByRole('button', {name: tab}).getAttribute('aria-current'), 'page')
    }
    assert.equal(calls.length, 1)
  })
}

test('old searches, personal profile and decisions stay independent across reloads and reset', async t => {
  const page = await browser.newPage({viewport: {width: 390, height: 844}, reducedMotion: 'reduce'})
  t.after(() => page.close())
  const queries = []
  await page.route('**/api/vacancies?**', route => {
    queries.push(Object.fromEntries(new URL(route.request().url()).searchParams))
    return route.fulfill({json: {items: [first, second], source_total: 2, has_more:false}})
  })
  await page.goto(origin, {waitUntil: 'domcontentloaded'})
  const legacy = {profession: 'инженер', skills: 'SQL', city: 'Москва', salary: 'от 90 000 ₽',
    format: 'Любой', searchDepth: 300, advanced: {travel: 'Редко'}}
  await page.evaluate(saved => localStorage.setItem('jobpilot.profile', JSON.stringify(saved)), legacy)
  await page.reload({waitUntil: 'domcontentloaded'})
  await page.getByRole('button', {name: 'Профиль', exact: true}).click()
  for (const field of ['Имя или псевдоним', 'Образование', 'Специальность', 'Опыт работы', 'Навыки', 'О себе']) {
    await page.getByLabel(field, {exact: true}).fill('Личные сведения')
  }
  await page.getByLabel('Возраст').fill('22')
  await page.getByRole('button', {name: 'Сохранить изменения'}).click()
  await page.getByText('Профиль сохранён').waitFor()
  await page.reload({waitUntil: 'domcontentloaded'})
  assert.equal(await page.getByLabel('Навыки').inputValue(), 'Личные сведения')
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('jobpilot.profile'))), legacy)
  assert.equal(queries.length, 0)
  await page.getByRole('button', {name: 'Лента', exact: true}).click()
  await page.getByRole('heading', {name: first.title}).waitFor()
  const originalQuery = {profession: 'инженер', skills: 'SQL', city: 'Москва', salary_min: '90000', work_format: 'any',
    page: '0', per_page: '50', source_limit: '50'}
  assert.deepEqual(queries[0], originalQuery)
  await page.getByRole('button', {name: 'В понравившиеся', exact: true}).click()
  await page.getByRole('heading', {name: second.title}).waitFor()
  const filterButton = page.getByRole('button', {name: /^Фильтры/})
  await filterButton.click()
  const dialog = page.getByRole('dialog')
  assert.equal(await dialog.getByRole('slider', {name: 'Глубина поиска'}).inputValue(), '300')
  await dialog.getByLabel('Включить вакансии из области').check()
  await dialog.getByLabel('Формат работы').selectOption('Удалённо')
  await dialog.getByLabel('Опыт работы').selectOption('1_3')
  await dialog.getByLabel('Образование').selectOption('higher')
  await dialog.getByLabel('Тип занятости').selectOption('full')
  await dialog.getByLabel('График работы').selectOption('shift')
  await dialog.getByRole('button', {name: 'Применить'}).click()
  await page.waitForFunction(() => document.querySelector('.feed-refresh:enabled') && !document.querySelector('dialog'))
  const applied = {...originalQuery, work_format: 'Удалённо', include_region: 'true',
    experience: '1_3', education: 'higher', employment: 'full', schedule: 'shift'}
  assert.deepEqual(queries.at(-1), applied)
  assert.equal(await filterButton.locator('b').innerText(), '9')
  await page.reload({waitUntil: 'domcontentloaded'})
  await page.getByRole('heading', {name: second.title}).waitFor()
  assert.deepEqual(queries.at(-1), applied)
  await filterButton.click()
  await dialog.getByLabel('Город', {exact: true}).fill('Абакан')
  assert.equal(await dialog.getByRole('checkbox', {name: /из области/}).count(), 0)
  await dialog.getByRole('button', {name: 'Применить'}).click()
  await page.waitForFunction(() => document.querySelector('.feed-refresh:enabled') && !document.querySelector('dialog'))
  assert.equal(queries.at(-1).city, 'Абакан')
  assert.equal(queries.at(-1).include_region, undefined)
  await filterButton.click()
  await dialog.getByRole('button', {name: 'Сбросить фильтры'}).click()
  await page.waitForFunction(() => document.querySelector('.feed-refresh:enabled') && !document.querySelector('dialog'))
  assert.deepEqual(queries.at(-1), {profession: '', skills: '', city: '', work_format: 'any',
    page: '0', per_page: '50', source_limit: '50'})
  assert.deepEqual(await page.evaluate(() => [
    JSON.parse(localStorage.getItem('jobpilot.profile')).advanced.travel,
    JSON.parse(localStorage.getItem('jobpilot.personal-profile')).age,
    JSON.parse(localStorage.getItem('jobpilot.liked')).length,
    JSON.parse(localStorage.getItem('jobpilot.history')).length,
  ]), ['Редко', '22', 1, 1])
})

for (const width of [375, 1440]) {
  test(`Prefora product switcher and empty sections at ${width}px`, async t => {
    const page = await browser.newPage({viewport: {width, height: 800}})
    t.after(() => page.close())
    await page.goto(origin, {waitUntil:'domcontentloaded'})
    const job = page.getByRole('button', {name:'Prefora Job', exact:true})
    await job.click()
    await page.keyboard.press('Escape')
    assert.equal(await job.getAttribute('aria-expanded'),'false')
    await job.click()
    await page.getByRole('link', {name:'Prefora AI', exact:true}).click()
    const ai = page.getByRole('button', {name:'Prefora AI', exact:true})
    await ai.waitFor()
    assert.equal(await page.title(),'Prefora AI')
    assert.equal(await page.locator('main, .mobile').count(),0)
    assert.equal(await page.getByRole('button').count(),1)
    const color = locator => locator.locator('.product-star').evaluate(node=>getComputedStyle(node).color)
    assert.equal(await color(ai),'rgb(250, 96, 105)')
    await ai.click()
    await page.getByRole('link', {name:'Prefora Lab', exact:true}).click()
    const lab = page.getByRole('button', {name:'Prefora Lab', exact:true})
    await lab.waitFor()
    assert.equal(await page.title(),'Prefora Lab')
    assert.equal(await color(lab),'rgb(157, 221, 237)')
    await page.reload({waitUntil:'domcontentloaded'})
    await lab.click()
    await page.getByRole('link', {name:'Prefora Job', exact:true}).click()
    assert.equal(await color(job),'rgb(121, 231, 203)')
    await page.getByRole('heading', {name:'Поиск вакансий с Prefora Job'}).waitFor()
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  })
}

test('applying a city while another page is pending starts a new search at page zero', async t => {
  const page = await browser.newPage({reducedMotion: 'reduce'})
  t.after(() => page.close())
  const requests = []
  let stalled
  await page.route('**/api/vacancies?**', route => {
    const query = new URL(route.request().url()).searchParams
    requests.push([query.get('city'), query.get('page')])
    if (query.get('city')) return route.fulfill({json: {items: [third], source_total: 1, has_more:false}})
    if (query.get('page') === '1') { stalled = route; return }
    return route.fulfill({json: {items: [first], source_total: 50}})
  })
  const pending = page.waitForRequest(req => new URL(req.url()).searchParams.get('page') === '1')
  await page.goto(origin + '#feed', {waitUntil: 'domcontentloaded'})
  await pending
  await page.getByRole('button', {name: /^Фильтры/}).click()
  await page.getByLabel('Город', {exact: true}).fill('Абакан')
  await page.getByRole('button', {name: 'Применить'}).click()
  await page.getByRole('heading', {name: third.title}).waitFor()
  await stalled.fulfill({json: {items: [second], source_total: 1}})
  assert.deepEqual(requests, [['', '0'], ['', '1'], ['Абакан', '0']])
  await page.getByRole('button', {name: 'Пропустить', exact: true}).click()
  await page.getByText('Все найденные вакансии просмотрены').waitFor()
})
