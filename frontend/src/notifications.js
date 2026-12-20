export const notificationKey = 'jobpilot.notifications'

export function readInbox(storage = localStorage) {
  try {
    const saved = JSON.parse(storage.getItem(notificationKey))
    if (Array.isArray(saved?.items) && Array.isArray(saved.known)) return saved
  } catch { /* Start with an empty local inbox. */ }
  return {items: [], known: null}
}

export function recordEvent(inbox, text, id = crypto.getRandomValues(new Uint32Array(4)).join('-'), category = 'app') {
  const item = {id, text, category, time: new Date().toISOString(), read: false}
  return {...inbox, items: [item, ...inbox.items].slice(0, 100)}
}

export function notificationCategory(item) {
  if (item.category) return item.category
  // Older inboxes stored recommendation events as plain text.
  return item.text === 'Рекомендованные фильтры применены' ? 'work' : 'app'
}

export function checkUpdates(inbox, updates) {
  const published = updates.filter(note => !note.id.endsWith('-local'))
  const ids = published.map(note => note.id)
  const known = new Set(inbox.known ?? ids)
  let result = inbox
  const previous = published.findIndex(note => known.has(note.id))
  const arrivals = previous < 0 ? published : published.slice(0, previous)
  for (const note of [...arrivals].reverse()) {
    result = recordEvent(result, 'Вышло обновление Prefora Job — ' + note.title, 'update-' + note.id)
  }
  for (const id of ids) known.add(id)
  return {...result, known: [...known]}
}

export function markRead(inbox, id) {
  return {...inbox, items: inbox.items.map(item => !id || item.id === id ? {...item, read: true} : item)}
}
