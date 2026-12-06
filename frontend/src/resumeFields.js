import {advancedFields, regionForCity} from './filters.js'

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

export function previewRows(analysis) {
  return Object.entries({profile:profileFields, filters:searchFields}).flatMap(([group, fields]) =>
    fields.flatMap(field => {
      const parsed = analysis[group][field.name]
      if (parsed == null) return []
      const value = group === 'filters' ? parsed.value : parsed
      return [{...field, group, value:String(value), evidence: group === 'filters' ? parsed.evidence : '', selected:true}]
    }))
}

export function selectedChanges(rows, scope) {
  const changes = {profile:{}, filters:{}}
  for (const row of rows) {
    const value = row.value.trim()
    if (row.selected && value && (scope === 'all' || row.group === scope)) changes[row.group][row.name] = value
  }
  return changes
}

export function mergeSearch(filters, changes) {
  const next = {...filters, advanced:{...filters.advanced}}
  for (const [name, value] of Object.entries(changes)) {
    if (advancedFields.some(field => field.key === name)) next.advanced[name] = value
    else next[name] = value
  }
  if (regionForCity(next.city) !== regionForCity(filters.city)) next.includeRegion = false
  return next
}
