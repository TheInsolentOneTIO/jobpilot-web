import {fetchSourceJson} from './sourceRequest.js'

const PAGE_SIZE = 50
const MAX_DEPTH = 500

export function createSearchProgress() {
  return {items: [], sourceTotal: 0, checkedTotal: 0, matchedTotal: 0, availableTotal: null, nextPage: 0, done: false, exhausted: false}
}

// Keep the same upstream limit throughout the search: offset is a page number.
export async function searchPages(apiUrl, params, depth, signal, fetcher = fetch, {
  progress = createSearchProgress(), onPage = () => {},
  onFallback = () => {}, onRequest = () => {},
} = {}) {
  const target = Math.min(MAX_DEPTH, Math.max(PAGE_SIZE, Number(depth) || 100))
  const emptyPageLimit = Math.max(3, Math.ceil(target / PAGE_SIZE))
  let emptyPages = 0
  while (!progress.done) {
    signal?.throwIfAborted()
    const query = new URLSearchParams({
      ...params, page: String(progress.nextPage), per_page: String(PAGE_SIZE), source_limit: String(PAGE_SIZE),
    })
    const remaining = target - progress.checkedTotal
    if (remaining < PAGE_SIZE) query.set('check_limit', String(remaining))
    let data
    onRequest()
    try {
      data = await fetchSourceJson(`${apiUrl}/api/vacancies?${query}`, signal, fetcher)
    } catch (error) {
      if (signal?.aborted || error.name === 'AbortError') throw error
      return {failedPage: progress.nextPage, status: error.status}
    }
    signal?.throwIfAborted()
    if (data?.source_errors?.length || !Array.isArray(data?.items)) {
      if (data?.data_origin === 'cache' && Array.isArray(data.items)) onFallback(data)
      return {failedPage: progress.nextPage}
    }

    const sourceCount = data.source_total ?? data.items.length
    const checked = data.checked_total ?? sourceCount
    // Bound requests when the source repeatedly promises more data but sends no
    // usable records. A page with zero matches still counts as normal progress.
    emptyPages = checked === 0 ? emptyPages + 1 : 0
    if (emptyPages >= emptyPageLimit && (data.has_more === true || data.has_more == null && sourceCount > 0)) {
      return {failedPage: progress.nextPage}
    }
    progress.items.push(...data.items.map(job=>({...job, data_origin:data.data_origin ?? 'fresh',
      data_updated_at:data.snapshot ? data.updated_at : data.updated_at ?? Date.now()})))
    progress.sourceTotal += sourceCount
    progress.checkedTotal += checked
    progress.matchedTotal += data.matched_total ?? data.items.length
    progress.availableTotal = data.available_total ?? null
    progress.nextPage += 1
    // Filtered items can be empty even if more source records exist.
    progress.exhausted = data.has_more === false || (data.has_more == null && sourceCount === 0)
    progress.done = progress.exhausted || progress.checkedTotal >= target
    onPage(progress, data)
  }
  return {failedPage: null}
}
