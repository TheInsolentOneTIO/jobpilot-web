import assert from 'node:assert/strict'
import {after,before,test} from 'node:test'
import {chromium} from 'playwright-core'
import {createServer} from 'vite'
import {mkdir} from 'node:fs/promises'

let browser, server, origin
before(async () => {
  server = await createServer({cacheDir:'node_modules/.cache/vite-resume-tests',server:{host:'127.0.0.1',port:0},logLevel:'error'})
  await server.listen()
  origin = server.resolvedUrls.local[0]
  browser = await chromium.launch({channel:'chrome'})
})
after(async () => {await browser?.close(); await server?.close()})

for (const [width,height,scope] of [[375,667,'profile'],[390,844,'filters'],[1440,900,'all']]) {
  test('resume preview, decisions and local inbox at '+width+'px', async t => {
    const page = await browser.newPage({viewport:{width,height},hasTouch:width<720,isMobile:width<720})
    t.after(()=>page.close())
    await page.route(/fonts\.(googleapis|gstatic)\.com/,route=>route.abort())
    const text = ['Вымышленный профиль', 'Город работы: Москва', 'Желаемая должность: Python-разработчик',
      'Минимальная зарплата: 100 000 рублей', 'Опыт работы: 2 года',
      'Направление подготовки: Информационные технологии', 'Навыки: SQL'].join('\n')
    let calls = 0
    await page.route('**/api/resume/extract',route=>{
      assert.equal(route.request().postData(),text)
      return route.fulfill({json:{text}})
    })
    await page.route('**/api/resume/analyze',route=>{
      calls++
      assert.equal(route.request().postData(),text)
      assert.equal(route.request().headers()['x-fictional-consent'],'yes')
      return route.fulfill({json:{profile:{name:'Тестовый пример',skills:'SQL',specialty:'Информационные технологии'},filters:{
        city:{value:'Москва',evidence:'Город работы: Москва'},
        profession:{value:'Python-разработчик',evidence:'Желаемая должность: Python-разработчик'},
        salary:{value:100000,evidence:'Минимальная зарплата: 100 000 рублей'},
        experience:{value:'1_3',evidence:'Опыт работы: 2 года'},
      }}})
    })
    await page.goto(origin)
    await page.getByRole('button',{name:'Открыть профиль'}).click()
    const smart = page.locator('.resume-assistant')
    await smart.locator('summary').click()
    await smart.getByLabel('Код доступа к тесту').fill('fictional-operator-password')
    await smart.locator('.resume-drop').evaluate((el,fixture)=>{
      const dt = new DataTransfer()
      dt.items.add(new File([fixture],'example.txt',{type:'text/plain'}))
      el.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}))
    },text)
    await smart.getByText('example.txt').waitFor()
    assert.equal(await smart.getByRole('button',{name:'Извлечь текст'}).isDisabled(),true)
    await smart.getByRole('checkbox').check()
    await smart.getByRole('button',{name:'Извлечь текст'}).click()
    await page.waitForFunction(()=>document.querySelector('.resume-assistant textarea').value.length>0)
    assert.equal(calls,0)
    await smart.getByRole('button',{name:'Отправить на анализ'}).click()
    await smart.getByRole('heading',{name:'Проверка результата'}).waitFor()
    const preview = smart.locator('.resume-preview')
    await preview.getByRole('textbox',{name:'Имя или псевдоним'}).fill('Тестовый псевдоним')
    await preview.getByRole('checkbox',{name:'Навыки'}).uncheck()
    await preview.getByLabel('Что применить').selectOption(scope)
    await preview.scrollIntoViewIfNeeded()
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    if(process.env.JOBPILOT_UI_SHOTS) {
      await mkdir('node_modules/.cache/resume-qa',{recursive:true})
      await page.screenshot({path:'node_modules/.cache/resume-qa/preview-'+width+'.png'})
    }
    page.once('dialog',dialog=>dialog.dismiss())
    await preview.getByRole('button',{name:'Применить выбранное'}).click()
    assert.equal(await page.evaluate(()=>localStorage.getItem('jobpilot.personal-profile')),null)
    page.once('dialog',dialog=>dialog.accept())
    await preview.getByRole('button',{name:'Применить выбранное'}).click()
    await smart.getByText('Выбранные изменения сохранены').waitFor()
    const saved = await page.evaluate(()=>['jobpilot.personal-profile','jobpilot.profile'].map(k=>JSON.parse(localStorage.getItem(k))))
    assert.equal(saved[0]?.name,scope==='filters'?undefined:'Тестовый псевдоним')
    assert.ok(!saved[0]?.skills)
    assert.equal(saved[0]?.specialty,scope==='filters'?undefined:'Информационные технологии')
    assert.equal(saved[1]?.city,scope==='profile'?undefined:'Москва')
    await page.getByRole('button',{name:'Уведомления',exact:true}).click()
    await page.reload()
    await page.getByText('Резюме успешно проанализировано').waitFor()
    assert.equal(await page.locator('.inbox li').count(),scope==='all'?3:2)
    await page.getByRole('button',{name:'Прочитать все'}).click()
    assert.equal(await page.locator('.inbox li button').count(),0)
    await page.getByRole('button',{name:'Очистить'}).click()
    await page.getByRole('heading',{name:'Уведомлений пока нет'}).waitFor()
    const storage = await page.evaluate(()=>JSON.stringify({...localStorage}))
    assert.ok(!storage.includes('fictional-operator-password') && !storage.includes(text))
    await page.route('**/api/vacancies?**', r=>r.fulfill({json:{items:[],source_total:0,matched_total:0}}))
    const request = page.waitForRequest('**/api/vacancies?**')
    await page.getByRole('button',{name:'Лента',exact:true}).click()
    const params = new URL((await request).url()).searchParams
    assert.equal(params.get('profession'),scope==='profile'?'':'Python-разработчик')
    assert.equal(params.get('city'),scope==='profile'?'':'Москва')
    assert.equal(params.get('salary_min'),scope==='profile'?null:'100000')
    assert.equal(params.get('experience'),scope==='profile'?null:'1_3')
    assert.equal(params.get('skills'),'')
  })
}

test('resume errors and cancellation leave local data alone',async t=>{
  const page=await browser.newPage()
  t.after(()=>page.close())
  let pending
  await page.route('**/api/resume/analyze', r=>{pending=r})
  await page.goto(origin+'#profile')
  const smart=page.locator('.resume-assistant')
  await smart.locator('summary').click()
  await smart.getByLabel('Код доступа к тесту').fill('fixture')
  await smart.getByLabel('Текст резюме').fill('Вымышленный пример для отмены.')
  await smart.getByRole('checkbox').check()
  const submit=smart.getByRole('button',{name:'Отправить на анализ'})
  await submit.click()
  await smart.getByRole('button',{name:'Отменить'}).click()
  await smart.getByText('Отменено',{exact:true}).waitFor()
  await pending.fulfill({json:{profile:{},filters:{}}})
  await page.unroute('**/api/resume/analyze')
  await page.route('**/api/resume/analyze',r=>r.fulfill({status:429,json:{detail:'Достигнут лимит. Повторите позже.'}}))
  await submit.click()
  await smart.getByText('Достигнут лимит. Повторите позже.').waitFor()
  assert.equal(await smart.locator('.resume-preview').count(),0)
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('jobpilot.notifications')).items.length),0)
})
