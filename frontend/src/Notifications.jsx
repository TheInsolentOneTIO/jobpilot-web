import {useEffect, useRef, useState} from 'react'
import {updates} from './UpdateJournal'
import {checkUpdates, markRead, notificationKey, readInbox, recordEvent} from './notifications.js'

export function useInbox() {
  const [inbox, setInbox] = useState(readInbox)
  const latest = useRef(inbox)
  function change(edit) {
    const stored = readInbox()
    const next = edit(stored.known === null ? latest.current : stored)
    latest.current = next
    try { localStorage.setItem(notificationKey, JSON.stringify(next)) } catch { /* Keep the live inbox usable. */ }
    setInbox(next)
  }
  useEffect(() => {
    change(saved => checkUpdates(saved, updates))
    function sync(event) {
      if (event.key === notificationKey || event.key === null) {
        latest.current = readInbox()
        setInbox(latest.current)
      }
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  return {items: inbox.items, notify: text => change(saved => recordEvent(saved, text)),
    read: id => change(saved => markRead(saved, id)), clear: () => change(saved => ({...saved, items: []}))}
}

export default function Notifications({inbox}) {
  return <section className="inbox"><h1>Уведомления</h1>
    {inbox.items.length ? <>
      <div className="inbox-tools">
        {inbox.items.some(item => !item.read) && <button onClick={() => inbox.read()}>Прочитать все</button>}
        <button onClick={inbox.clear}>Очистить</button>
      </div>
      <ul>{inbox.items.map(item => <li key={item.id}>
        <div><strong>{!item.read && <span className="unread-dot" aria-label="Непрочитано" role="img"/>}{item.text.replace(/^Вышло обновление JobPilot — /, 'Вышло обновление Prefora Job — ')}</strong><small>{new Date(item.time).toLocaleString('ru-RU')}</small></div>
        {!item.read && <button onClick={() => inbox.read(item.id)}>Отметить прочитанным</button>}
      </li>)}</ul>
    </> : <div className="empty"><h2>Уведомлений пока нет</h2><p>Здесь появятся события профиля и новые записи журнала.</p></div>}
  </section>
}
