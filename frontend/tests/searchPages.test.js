import test from 'node:test'
import assert from 'node:assert/strict'
import { createSearchProgress, searchPages } from '../src/searchPages.js'
import { claimDecision, collapseConsecutive, isViewed, uniqueUnseen } from '../src/vacancyIdentity.js'

const ok = (items, sourceTotal = 50, more = sourceTotal === 50, checked = sourceTotal) => ({
  ok: true,
  json: async () => ({items, source_total: sourceTotal, checked_total: checked, has_more: more, source_errors: []}),
})
const timedOut = () => ({
  ok: true,
  json: async () => ({items: [], source_errors: [{status: 504}]}),
})
const vacancy = (id) => ({id, source: 'Работа России', url: `https://example.org/${id}`})
const pageOf = (url) => Number(new URL(url).searchParams.get('page'))

for (const depth of [100, 500]) {
  test('checks ' + depth + ' valid records across short and empty intermediate pages', async () => {
    const progress = createSearchProgress()
    const offsets = []
    const filters = {city:'Москва', salary_min:'100000', experience:'1_3', education:'higher'}
    const fetcher = async url => {
      const query = new URL(url).searchParams
      const page = pageOf(url)
      for (const [key,value] of Object.entries(filters)) assert.equal(query.get(key),value)
      assert.equal(query.get('source_limit'),'50')
      offsets.push(page)
      if (!page) return ok([], 20, true)
      if (page === 1) return ok([], 0, true)
      const limit = Number(query.get('check_limit') ?? 50)
      return ok(limit < 50 ? [vacancy('last')] : [], 50, true, limit)
    }
    await searchPages('https://api.example', filters, depth, null, fetcher, {progress})
    assert.deepEqual(offsets, Array.from({length:depth/50 + 2}, (_,i) => i))
    assert.equal(progress.checkedTotal,depth)
    assert.equal(progress.sourceTotal,depth + 20)
    assert.equal(progress.matchedTotal,1)
    assert.equal(progress.exhausted,false)
    assert.equal(progress.done,true)
  })
}

test('20 available vacancies end a depth-100 search without another request', async () => {
  const progress = createSearchProgress()
  await searchPages('https://api.example', {}, 100, null, async () =>
    new Response(JSON.stringify({items:[],source_total:20,checked_total:20,matched_total:0,available_total:20,has_more:false})), {progress})
  assert.equal(progress.nextPage,1)
  assert.equal(progress.availableTotal,20)
  assert.equal(progress.checkedTotal,20)
  assert.equal(progress.exhausted,true)
})

test('a short page with unknown total is followed until an empty source page', async () => {
  const progress = createSearchProgress()
  await searchPages('https://api.example', {}, 100, null, async url =>
    ok([], pageOf(url) < 2 ? 20 : 0, null), {progress})
  assert.equal(progress.checkedTotal,40)
  assert.equal(progress.nextPage,3)
  assert.equal(progress.exhausted,true)
})

test('inconsistent source repeatedly promising more empty pages pauses and can recover', async () => {
  const progress = createSearchProgress()
  const first = await searchPages('https://api.example', {}, 100, null, async()=>ok([],0,true), {progress})
  assert.equal(first.failedPage,2)
  assert.equal(progress.done,false)
  await searchPages('https://api.example', {}, 100, null, async url=>{
    assert.equal(pageOf(url),2)
    return ok([vacancy('recovered')],1,false)
  }, {progress})
  assert.equal(progress.checkedTotal,1)
  assert.equal(progress.done,true)
})

test('loads pages in sequence, publishes progress and keeps filters and page size fixed', async () => {
  const events = []
  const fetcher = async (url) => {
    const query = new URL(url).searchParams
    const page = pageOf(url)
    assert.equal(query.get('per_page'), '50')
    assert.equal(query.get('source_limit'), '50')
    assert.equal(query.get('city'), 'Москва')
    events.push(`request-${page}`)
    return ok(page === 0 ? [] : [vacancy(page)], page === 2 ? 10 : 50)
  }
  const progress = createSearchProgress()
  const result = await searchPages('https://api.example', {city: 'Москва'}, 500, null, fetcher, {
    progress, onPage: ({nextPage}) => events.push(`ready-${nextPage - 1}`),
  })
  assert.equal(result.failedPage, null)
  assert.deepEqual(events, ['request-0', 'ready-0', 'request-1', 'ready-1', 'request-2', 'ready-2'])
  assert.equal(progress.sourceTotal, 110)
  assert.equal(progress.matchedTotal, 2)
  assert.equal(progress.done, true)
})

test('first-page timeout stops the search and a manual retry starts at page zero', async () => {
  const calls = []
  const progress = createSearchProgress()
  const fetcher = async (url) => {
    calls.push(pageOf(url))
    return calls.length === 1 ? timedOut() : ok([vacancy('first')], 1)
  }
  const run = () => searchPages('https://api.example', {}, 500, null, fetcher, {progress})
  assert.equal((await run()).failedPage, 0)
  assert.deepEqual(progress.items, [])
  assert.deepEqual(calls, [0])
  assert.equal((await run()).failedPage, null)
  assert.deepEqual(calls, [0, 0])
  assert.deepEqual(progress.items.map(({id}) => id), ['first'])
})

test('server fallback is shown without marking an unsuccessful page as fetched', async () => {
  const progress = createSearchProgress()
  const fallback = []
  let attempt = 0
  const item = vacancy('cached')
  const fetcher = async url => {
    assert.equal(pageOf(url), 0)
    if (++attempt > 1) return ok([item], 1)
    return new Response(JSON.stringify({items:[item],source_total:1,data_origin:'cache',updated_at:123,
      source_errors:[{status:504}]}))
  }
  const run = () => searchPages('https://api.example',{},100,null,fetcher,{progress,onFallback:page=>fallback.push(page)})
  assert.equal((await run()).failedPage,0)
  assert.equal(progress.nextPage,0)
  assert.equal(fallback[0].updated_at,123)
  assert.equal((await run()).failedPage,null)
  assert.equal(progress.items[0].data_origin,'fresh')
})

test('later timeout retains cards and resumes at the failed page without repeating a swipe', async () => {
  const calls = []
  const progress = createSearchProgress()
  const seen = new Set()
  const fetcher = async (url) => {
    const page = pageOf(url)
    calls.push(page)
    if (page === 0) return ok([vacancy('a'), vacancy('b')])
    if (calls.length === 2) return timedOut()
    return ok([vacancy('a'), vacancy('c')], 2)
  }
  const queue = () => collapseConsecutive(uniqueUnseen(progress.items, new Set(), []))
  const run = () => searchPages('https://api.example', {}, 200, null, fetcher, {progress})
  assert.equal((await run()).failedPage, 1)
  assert.deepEqual(calls, [0, 1])
  assert.deepEqual(queue().map(({id}) => id), ['a', 'b'])
  assert.equal(claimDecision({current: false}, seen, queue()[0]), true)
  assert.equal((await run()).failedPage, null)
  assert.deepEqual(calls, [0, 1, 1])
  assert.equal(progress.sourceTotal, 52)
  assert.deepEqual(queue().map(({id}) => id), ['a', 'b', 'c'])
  const restored = new Set(JSON.parse(JSON.stringify([...seen])))
  assert.deepEqual(queue().filter((job) => !isViewed(restored, job)).map(({id}) => id), ['b', 'c'])
})

test('bounds depth and propagates cancellation without another request', async () => {
  let calls = 0
  await searchPages('https://api.example', {}, 900, null, async () => { calls++; return ok([]) })
  assert.equal(calls, 10)
  const controller = new AbortController()
  const progress = createSearchProgress()
  const fetcher = async () => { controller.abort(); return ok([vacancy('a')]) }
  await assert.rejects(searchPages('https://api.example', {}, 100, controller.signal, fetcher, {progress}), {name: 'AbortError'})
  assert.deepEqual(progress.items, [])
})
