import {advancedFields, regionForCity, savedFilterValue} from './filters.js'

export const profileFields = [
  {name:'name', label:'Имя или псевдоним'}, {name:'age', label:'Возраст', type:'number'},
  {name:'education', label:'Образование'}, {name:'specialty', label:'Специальность'},
  {name:'experience', label:'Опыт работы', multiline:true}, {name:'skills', label:'Навыки', multiline:true},
  {name:'about', label:'О себе', multiline:true},
]

export const searchFields = [
  {name:'profession',label:'Профессия',max:150}, {name:'skills',label:'Навыки',max:200},
  {name:'city',label:'Город',max:100}, {name:'salary',label:'Минимальная зарплата, ₽',type:'number'},
  ...advancedFields.map(field => ({name:field.key, label:field.label, options:field.options})),
  {name:'format',label:'Формат работы',options:[['Удалённо','Удалённая работа']]},
]

export function previewRows(analysis, savedFilters = {}) {
  return Object.entries({profile:profileFields, filters:searchFields}).flatMap(([group, fields]) =>
    fields.flatMap(field => {
      const parsed = analysis[group][field.name]
      if (parsed == null) {
        const previous = savedFilters.aiApplied?.[field.name]
        if (group !== 'filters' || previous == null || savedFilterValue(savedFilters, field.name) !== previous) return []
        const previousLabel = field.options?.find(([key]) => key === previous)?.[1] ?? previous
        return [{...field, group, selected:true, reset:true, previousLabel}]
      }
      const value = group === 'filters' ? parsed.value : parsed
      return [{...field, group, value:String(value), evidence: group === 'filters' ? parsed.evidence : '', selected:true}]
    }))
}

export function selectedChanges(rows, scope) {
  const changes = {profile:{}, filters:{}}
  for (const row of rows) {
    if (!row.selected || (scope !== 'all' && row.group !== scope)) continue
    if (row.reset) { changes.filters[row.name] = null; continue }
    const value = row.value.trim()
    if (value) changes[row.group][row.name] = value
  }
  return changes
}

export function mergeSearch(filters, changes) {
  const next = {...filters, advanced:{...filters.advanced}}
  const owned = {...filters.aiApplied}
  for (const [name, value] of Object.entries(changes)) {
    const previous = savedFilterValue(filters, name)
    if (value === null && (!Object.hasOwn(owned, name) || owned[name] !== previous)) continue
    const advanced = advancedFields.some(field => field.key === name)
    if (advanced) next.advanced[name] = value ?? 'any'
    else next[name] = value ?? (name === 'format' ? 'any' : '')
    if (value === null) delete owned[name]
    else if (previous !== value) owned[name] = value
  }
  if (filters.aiApplied || Object.keys(owned).length) next.aiApplied = owned
  if (regionForCity(next.city) !== regionForCity(filters.city)) next.includeRegion = false
  return next
}
