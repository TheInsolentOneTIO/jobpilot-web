import React, { useEffect, useRef, useState } from 'react'
import './home-profile.css'
import ResumeAssistant from './ResumeAssistant'
import ResearchPanel from './ResearchPanel'
import {mergeSearch, profileFields as fields, searchFields} from './resumeFields'
import {readFilters, savedFilterValue} from './filters'
import './resume.css'

const storageKey = 'jobpilot.personal-profile'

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

export default function PersonalProfile({ onClear, apiUrl, applyFilters, notify, history }) {
  const [draft, setDraft] = useState(readPersonalProfile)
  const [notice, setNotice] = useState('')
  const timer = useRef()
  useEffect(() => () => window.clearTimeout(timer.current), [])

  function save(event) {
    event.preventDefault()
    window.clearTimeout(timer.current)
    try {
      const previous = readPersonalProfile()
      localStorage.setItem(storageKey, JSON.stringify(draft))
      if (fields.some(field => draft[field.name] !== previous[field.name])) notify('Профиль обновлён')
      setNotice('Профиль сохранён')
      timer.current = window.setTimeout(() => setNotice(''), 3000)
    } catch {
      setNotice('Не удалось сохранить профиль в этом браузере.')
    }
  }

  function applyAnalysis({profile, filters}) {
    const saved = readPersonalProfile()
    const search = readFilters()
    const next = mergeSearch(search, filters)
    const changedProfile = Object.keys(profile).filter(key => saved[key] !== profile[key])
    const changedSearch = searchFields.filter(({name}) => name in filters &&
      savedFilterValue(search, name) !== savedFilterValue(next, name))
    if (profile.age && (!/^\d+$/.test(profile.age) || +profile.age < 1 || +profile.age > 120) ||
        filters.salary && (!/^\d+$/.test(filters.salary) || +filters.salary < 1 || +filters.salary > 100000000)) {
      window.alert('Проверьте возраст (1–120) и зарплату (1–100 000 000 ₽).'); return false
    }
    const labels = [
      ...fields.filter(f => f.name in profile).map(f => 'Профиль — ' + f.label),
      ...searchFields.filter(f => f.name in filters).map(f => 'Поиск — ' + f.label + (filters[f.name] === null ? ' (снять ограничение)' : '')),
    ]
    if (!window.confirm('Сохранить выбранные значения? Заполненные поля из списка будут заменены.\n\n' + labels.join('\n'))) return false
    const original = localStorage.getItem(storageKey)
    try {
      if (changedProfile.length) localStorage.setItem(storageKey, JSON.stringify({...saved, ...profile}))
      if (changedSearch.length) applyFilters(next)
    } catch {
      if (changedProfile.length) {
        if (original === null) localStorage.removeItem(storageKey)
        else localStorage.setItem(storageKey, original)
      }
      setNotice('Не удалось сохранить изменения в браузере.'); return false
    }
    setDraft(current => ({...current, ...profile}))
    if (changedProfile.length) notify('Профиль обновлён')
    if (changedSearch.length) notify('Рекомендованные фильтры применены', 'work')
    return true
  }

  return (
    <section className="jp-personal" aria-labelledby="personal-title">
      <h1 id="personal-title">Личный профиль</h1>
      <p className="personal-intro">Заполните только те поля, которые хотите. Данные хранятся в этом браузере и не влияют на поиск вакансий.</p>
      <ResumeAssistant apiUrl={apiUrl} onApply={applyAnalysis} notify={notify}/>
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
      <ResearchPanel history={history}/>
      <button type="button" className="clear-history" onClick={onClear}>Очистить историю и избранное</button>
    </section>
  )
}
