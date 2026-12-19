const MAX_AGE = 24 * 60 * 60 * 1000
const MAX_SEARCHES = 20
const MAX_SEARCH_BYTES = 1024 * 1024
let database

export function feedCacheKey(apiUrl, params, depth) {
  return JSON.stringify([apiUrl, Object.entries(params).sort(([a], [b]) => a.localeCompare(b)), depth])
}

export function sourceCacheKey(key, info) {
  if (info?.mode !== 'sqlite') return key
  const scope = [key, 'sqlite', info.updated_at, info.regions]
  if (info.version) scope.push(info.version)
  return JSON.stringify(scope)
}

function openDatabase() {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('prefora-feed-cache', 2)
    request.onupgradeneeded = () => {
      const store = request.result.objectStoreNames.contains('searches')
        ? request.transaction.objectStore('searches')
        : request.result.createObjectStore('searches', {keyPath:'key'})
      store.createIndex('byTouchedAt','touchedAt')
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => { db.close(); database = null }
      resolve(db)
    }
    request.onerror = () => { database = null; reject(request.error) }
  })
}

function recent(page, now) {
  const stored = page?.snapshot ? page.cached_at : page?.updated_at
  return stored > 0 && now - stored < MAX_AGE
}

export async function readFeedCache(key, now = Date.now()) {
  const db = await openDatabase()
  const request = db.transaction('searches').objectStore('searches').get(key)
  const saved = await new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  return (saved?.pages ?? []).map(page => recent(page, now) ? page : null)
}

export async function saveFeedPage(key, index, page, done) {
  if (page.source_errors?.length || !Array.isArray(page.items)) return
  const db = await openDatabase()
  const tx = db.transaction('searches', 'readwrite')
  const store = tx.objectStore('searches')
  const now = Date.now()
  const request = store.get(key)
  request.onsuccess = () => {
    const saved = request.result
    const pages = (saved?.pages ?? []).map(item => recent(item, now) ? item : null)
    const updated = page.snapshot ? {...page, cached_at:now} : {...page, updated_at:page.updated_at ?? now}
    if (!recent(updated, now) || (pages[index]?.updated_at ?? 0) > updated.updated_at) return
    pages[index] = updated
    if (done) pages.length = index + 1
    const row = {key, pages, touchedAt:now}
    if (new TextEncoder().encode(JSON.stringify(row)).length > MAX_SEARCH_BYTES) return
    store.put(row)
    // Walk index keys only. Other searches' vacancy payloads stay in IndexedDB.
    const indexRequest = store.index('byTouchedAt').openKeyCursor(null,'prev')
    let kept = 0
    indexRequest.onsuccess = () => {
      const cursor = indexRequest.result
      if (!cursor) return
      if (cursor.primaryKey !== key) {
        if (kept >= MAX_SEARCHES - 1 || now - cursor.key >= MAX_AGE) store.delete(cursor.primaryKey)
        else kept++
      }
      cursor.continue()
    }
  }
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve
    tx.onabort = () => reject(tx.error)
  })
}

export function cachedCards(page) {
  return page.items.map(job => ({...job, data_origin:'cache', data_updated_at:page.updated_at}))
}
