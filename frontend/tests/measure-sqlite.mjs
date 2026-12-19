// Manual benchmark: run with a local SQLite backend already running.
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {createServer} from 'vite'

const api = process.env.LOCAL_SQLITE_API || 'http://127.0.0.1:8000'
assert.equal(new URL(api).hostname,'127.0.0.1')
assert.equal((await (await fetch(api+'/api/vacancy-source')).json()).mode,'sqlite')
const server = await createServer({define:{'import.meta.env.VITE_API_URL':JSON.stringify('')},
  server:{host:'127.0.0.1',port:0,proxy:{'/api':api}},logLevel:'error'})
let browser
try {
  await server.listen()
  browser = await chromium.launch({channel:'chrome'})
  for (const filters of [{},{city:'Москва',salary:'100000'},{profession:'Преподаватель'}]) {
    const times = []
    for (let attempt=0; attempt<5; attempt++) {
      const page = await browser.newPage({viewport:{width:390,height:844}, reducedMotion:'reduce'})
      try {
        await page.route(/fonts\.(googleapis|gstatic)\.com/,r=>r.abort())
        await page.goto(server.resolvedUrls.local[0],{waitUntil:'domcontentloaded'})
        const feed = page.getByRole('button',{name:'Лента',exact:true})
        await feed.waitFor()
        await page.evaluate(values=>localStorage.setItem('jobpilot.profile',JSON.stringify(values)),filters)
        await page.reload({waitUntil:'domcontentloaded'})
        await feed.waitFor()
        const time = await feed.evaluate(button=>new Promise((resolve,reject)=>{
          const timeout=setTimeout(()=>{observer.disconnect(); reject(new Error('No card within 10 seconds'))},10000)
          const start=performance.now()
          const observer=new MutationObserver(()=>{
            const card=document.querySelector('.card h2')
            if (!card?.getBoundingClientRect().width) return
            observer.disconnect()
            requestAnimationFrame(()=>requestAnimationFrame(()=>{
              clearTimeout(timeout)
              resolve(performance.now()-start)
            }))
          })
          observer.observe(document.body,{childList:true,subtree:true})
          button.click()
        }))
        times.push(Math.round(time))
        assert.ok(await page.getByText(/Локальная база · Москва, Московская область/).isVisible())
        await page.getByRole('button',{name:'Подробнее о вакансии'}).click()
        const url = await page.locator('.original-vacancy').getAttribute('href')
        const [company,id] = new URL(url).pathname.split('/').slice(-2)
        const detail = await (await fetch(api+'/api/vacancies/'+company+'/'+id)).json()
        assert.equal(detail.id,'trudvsem-'+id)
        assert.equal(detail.title,await page.locator('.card h2').textContent())
        if (filters.city) {
          assert.equal(detail.city,filters.city)
          assert.ok((detail.salary_to || detail.salary_from)>=100000)
        }
        if (filters.profession) assert.ok(detail.title.toLowerCase().includes('преподаватель'))
      } finally {await page.close()}
    }
    console.log(JSON.stringify({filters,ms:times,median:[...times].sort((a,b)=>a-b)[2]}))
  }
} finally {await browser?.close(); await server.close()}
