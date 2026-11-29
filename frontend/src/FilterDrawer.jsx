import {useEffect, useRef, useState} from 'react'
import {X} from 'lucide-react'
import {advancedFields, advancedValue, regionForCity, resetFilters} from './filters.js'
import './filters.css'

export function FilterDrawer({filters, onApply, onClose}) {
  const dialog = useRef(null)
  const [draft, setDraft] = useState(filters)
  const region = regionForCity(draft.city)
  const legacyFormat = ['Офис', 'Гибрид'].includes(draft.format)

  useEffect(() => {
    const trigger = document.activeElement
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    if (!dialog.current.open) dialog.current.showModal()
    return () => {
      document.body.style.overflow = previousOverflow
      trigger?.focus({preventScroll: true})
    }
  }, [])

  function update(key, value) {
    setDraft(current => {
      if (key === 'city' && regionForCity(current.city) !== regionForCity(value)) {
        return {...current, city: value, includeRegion: false}
      }
      return {...current, [key]: value}
    })
  }

  return <dialog ref={dialog} className="filter-drawer" aria-labelledby="filter-title"
    onCancel={event => { event.preventDefault(); onClose() }}
    onClick={event => { if (event.target === dialog.current) onClose() }}>
    <form className="filter-form" onSubmit={event => { event.preventDefault(); onApply(draft) }}>
      <div className="filter-heading">
        <h2 id="filter-title">Фильтры</h2>
        <button type="button" className="filter-close" aria-label="Закрыть фильтры" onClick={onClose} autoFocus><X aria-hidden="true"/></button>
      </div>
      <div className="filter-scroll">
        <fieldset className="filter-group">
          <legend>Основные</legend>
          <div className="filter-fields">
            <label className="filter-wide">Профессия<input value={draft.profession} maxLength={150} placeholder="Например, дизайнер"
              onChange={event => update('profession', event.target.value)}/></label>
            <label className="filter-wide">Навыки<input value={draft.skills} maxLength={200} placeholder="Например, Figma, Photoshop"
              onChange={event => update('skills', event.target.value)}/></label>
            {draft.profession.trim() && draft.skills.trim() && <p className="filter-note filter-wide">Поиск идёт по профессии. Чтобы искать по навыкам, оставьте поле «Профессия» пустым.</p>}
            <label>Минимальная зарплата, ₽<input value={draft.salary} inputMode="numeric" placeholder="Не важно"
              onChange={event => update('salary', event.target.value)}/></label>
            <label>Город<input value={draft.city} maxLength={100} placeholder="Не важно" onChange={event => update('city', event.target.value)}/></label>
            {region && <label className="filter-check filter-wide">
              <input type="checkbox" checked={draft.includeRegion} onChange={event => update('includeRegion', event.target.checked)}/>
              <span>Включить вакансии из области<small aria-hidden="true">{region}</small></span>
            </label>}
            <label className="filter-wide">Формат работы<select value={draft.format} onChange={event => update('format', event.target.value)}>
              <option value="any">Не важно</option><option value="Удалённо">Удалённая работа</option>
              {legacyFormat && <option value={draft.format}>{draft.format} (ранее сохранено)</option>}
            </select></label>
            {legacyFormat && <p className="filter-note filter-wide">Источник редко указывает этот формат явно. Можно выбрать «Не важно».</p>}
          </div>
        </fieldset>
        <fieldset className="filter-group">
          <legend>Дополнительные</legend>
          <div className="filter-fields filter-advanced">
            {advancedFields.map(field => <label key={field.key}>{field.label}
              <select name={field.key} value={advancedValue(field, draft)}
                onChange={event => { const value = event.target.value; setDraft(current => ({...current, advanced: {...current.advanced, [field.key]: value}})) }}>
                <option value="any">Не важно</option>
                {field.options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>)}
          </div>
          <p className="filter-note">При выбранном условии показываем вакансии, где оно указано. Для опыта достаточно пересечения диапазонов. «До 1 года» включает один год.</p>
        </fieldset>
        <fieldset className="filter-group filter-search">
          <legend>Загрузка вакансий</legend>
          <label className="filter-depth"><span>Глубина поиска <b>{draft.searchDepth}</b></span>
            <input type="range" aria-label="Глубина поиска" min="100" max="500" step="100" value={draft.searchDepth}
              onChange={event => update('searchDepth', Number(event.target.value))}/>
          </label>
          <p className="filter-note">Столько объявлений проверяем до применения фильтров.</p>
          <label className="filter-check"><input type="checkbox" checked={draft.apiEnabled} onChange={event => update('apiEnabled', event.target.checked)}/>
            Загружать из «Работы России»</label>
        </fieldset>
      </div>
      <div className="filter-footer">
        <button type="button" className="filter-reset" onClick={() => onApply(resetFilters(filters))}>Сбросить фильтры</button>
        <button type="submit" className="filter-apply">Применить</button>
      </div>
    </form>
  </dialog>
}

export default FilterDrawer
