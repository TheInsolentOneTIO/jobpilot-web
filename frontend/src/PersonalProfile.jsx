import React, { useEffect, useRef, useState } from 'react'
import './home-profile.css'

const storageKey = 'jobpilot.personal-profile'
const fields = [
  { name: 'name', label: 'Имя или псевдоним' },
  { name: 'age', label: 'Возраст', type: 'number' },
  { name: 'education', label: 'Образование' },
  { name: 'specialty', label: 'Специальность' },
  { name: 'experience', label: 'Опыт работы', multiline: true },
  { name: 'skills', label: 'Навыки', multiline: true },
  { name: 'about', label: 'О себе', multiline: true },
]

function readPersonalProfile() {
  let saved
  try {
    saved = JSON.parse(localStorage.getItem(storageKey))
  } catch {
    // The form is also usable when browser storage is unavailable.
  }
  return Object.fromEntries(fields.map(({ name }) => [
    name, typeof saved?.[name] === 'string' ? saved[name] : '',
  ]))
}

export default function PersonalProfile({ onClear }) {
  const [draft, setDraft] = useState(readPersonalProfile)
  const [notice, setNotice] = useState('')
  const timer = useRef()
  useEffect(() => () => window.clearTimeout(timer.current), [])

  function save(event) {
    event.preventDefault()
    window.clearTimeout(timer.current)
    try {
      localStorage.setItem(storageKey, JSON.stringify(draft))
      setNotice('Профиль сохранён')
      timer.current = window.setTimeout(() => setNotice(''), 3000)
    } catch {
      setNotice('Не удалось сохранить профиль в этом браузере.')
    }
  }

  return (
    <section className="jp-personal" aria-labelledby="personal-title">
      <h1 id="personal-title">Личный профиль</h1>
      <p className="personal-intro">Заполните только те поля, которые хотите. Данные хранятся в этом браузере и не влияют на поиск вакансий.</p>
      <form className="personal-form" onSubmit={save}>
        {fields.map(({ name, label, type = 'text', multiline }) => {
          const props = {
            name,
            value: draft[name],
            onChange: (event) => {
              const value = event.target.value
              setDraft((previous) => ({ ...previous, [name]: value }))
              setNotice('')
            },
          }
          return (
            <label key={name} className={name === 'about' ? 'personal-wide' : undefined}>
              {label}
              {multiline
                ? <textarea {...props} rows={2} />
                : <input {...props} type={type} min={type === 'number' ? 0 : undefined} />}
            </label>
          )
        })}
        <div className="personal-actions">
          <button type="submit">Сохранить изменения</button>
          <span role="status">{notice}</span>
        </div>
      </form>
      <button type="button" className="clear-history" onClick={onClear}>Очистить историю и избранное</button>
    </section>
  )
}
