import {useEffect, useRef, useState} from 'react'
import {updates} from './UpdateJournal'
import {checkUpdates, markRead, notificationCategory, notificationKey, readInbox, recordEvent} from './notifications.js'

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
  return {items: inbox.items, notify: (text, category) => change(saved => recordEvent(saved, text, undefined, category)),
    readAll: () => change(saved => markRead(saved))}
}

export default function Notifications({inbox}) {
  return <section className="inbox"><h1>Уведомления</h1>
    {inbox.items.some(item => !item.read) && <div className="inbox-tools">
      <button onClick={inbox.readAll}>Прочитать все</button>
    </div>}
    {['app','work'].map(category => {
      const items = inbox.items.filter(item => notificationCategory(item) === category)
      const title = category === 'app' ? 'Приложение' : 'Работа'
      return <section key={category} className="inbox-group" aria-label={title}>
        <h2>{title}</h2>
        {items.length ? <ul>{items.map(item => <li key={item.id}>
          <strong>{!item.read && <span className="unread-dot" aria-label="Непрочитано" role="img"/>}
            {item.text.replace(/^Вышло обновление JobPilot — /, 'Вышло обновление Prefora Job — ')}</strong>
          <small>{new Date(item.time).toLocaleString('ru-RU')}</small>
        </li>)}</ul> : <p>{category === 'app'
          ? 'Здесь появятся обновления приложения и изменения профиля.'
          : 'Здесь появятся изменения фильтров и новые вакансии при обновлении ленты.'}</p>}
      </section>
    })}
  </section>
}
