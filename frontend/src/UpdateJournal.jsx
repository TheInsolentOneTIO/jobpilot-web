import {useState} from 'react'
import {collectUpdates} from './updateNotes.js'

export const updates = collectUpdates(import.meta.glob('./updates/*.md', {
  query: '?raw', import: 'default', eager: true,
}))

export function UpdateBody({blocks}) {
  return blocks.map((block, index) => {
    if (block.type === 'heading') {
      const Heading = 'h' + Math.min(6, Math.max(4, block.level + 2))
      return <Heading key={index}>{block.text}</Heading>
    }
    if (block.type === 'ul' || block.type === 'ol') {
      const List = block.type
      return <List key={index} start={block.start}>
        {block.items.map((text, i) => <li key={i}>{text}</li>)}
      </List>
    }
    return <p key={index}>{block.text}</p>
  })
}

const dateFormat = new Intl.DateTimeFormat('ru-RU', {day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'})
function displayDate(date) {
  const value = new Date(date + 'T00:00:00Z')
  return Number.isNaN(value.getTime()) || value.toISOString().slice(0, 10) !== date ? date : dateFormat.format(value)
}

export default function UpdateJournal() {
  const [id, setId] = useState(updates[0]?.id)
  const selected = updates.find(update => update.id === id) ?? updates[0]
  return <section className="update-journal" aria-labelledby="updates-title">
    <h2 id="updates-title">Обновления</h2>
    {selected ? <>
      <p className="update-intro">История изменений Prefora Job. Даты записей с хешем взяты из Git.</p>
      <div className="update-browser">
        <ul className="update-list" aria-label="Список обновлений">
          {updates.map(update => <li key={update.id}>
            <button type="button" onClick={() => setId(update.id)} aria-controls="update-entry"
              aria-pressed={selected.id === update.id}>
              {update.date && <time dateTime={update.date}>{displayDate(update.date)}</time>}
              <span>{update.title}</span>
            </button>
          </li>)}
        </ul>
        <select className="update-select" value={selected.id} aria-label="Выберите обновление"
          aria-controls="update-entry" onChange={event => setId(event.target.value)}>
          {updates.map(update => <option key={update.id} value={update.id}>
            {[update.title, update.date && displayDate(update.date)].filter(Boolean).join(' · ')}
          </option>)}
        </select>
        <article id="update-entry" className="update-entry" aria-labelledby="update-title">
          <div className="update-meta">
            {selected.date && <time dateTime={selected.date}>{displayDate(selected.date)}</time>}
            {selected.commit && <code aria-label={'Коммит ' + selected.commit}>{selected.commit}</code>}
          </div>
          <h3 id="update-title">{selected.title}</h3>
          <UpdateBody blocks={selected.blocks}/>
        </article>
      </div>
    </> : <p>Записей пока нет.</p>}
  </section>
}
