const STORAGE_KEY = 'jobpilot.profile'

export const advancedFields = [
  {key: 'experience', label: 'Опыт работы', options: [
    ['no_experience', 'Без опыта'], ['under_1', 'До 1 года'], ['1_3', '1–3 года'],
    ['3_5', '3–5 лет'], ['over_5', 'Более 5 лет'],
  ]},
  {key: 'education', label: 'Образование', options: [
    ['none', 'Не требуется'], ['secondary', 'Среднее'], ['vocational', 'Среднее профессиональное'], ['higher', 'Высшее'],
  ]},
  {key: 'employment', label: 'Тип занятости', options: [
    ['full', 'Полная'], ['part', 'Частичная'], ['temporary', 'Временная'], ['internship', 'Стажировка'],
  ]},
  {key: 'schedule', label: 'График работы', options: [
    ['full_day', 'Полный день'], ['shift', 'Сменный'], ['flexible', 'Гибкий'], ['rotation', 'Вахтовый'],
  ]},
]

const defaults = {
  profession: '', skills: '', salary: '', city: '', format: 'any',
  includeRegion: false, searchDepth: 100, apiEnabled: true,
}

// Older profiles used Russian labels in advanced, including preferences the source cannot verify.
// Keep those preferences on disk, and send only values with a supported equivalent.
export function advancedValue(field, filters) {
  const value = filters.advanced?.[field.key]
  return field.options.find(([key, label]) => key === value || label === value)?.[0] ?? 'any'
}

export function savedFilterValue(filters, name) {
  const advanced = advancedFields.find(field => field.key === name)
  return advanced ? advancedValue(advanced, filters) : filters[name]
}

export function regionForCity(city) {
  const name = city.trim().toLowerCase().replace(/^г(?:ород\s+|\.\s*|\s+)/u, '')
  if (name === 'москва') return 'Московская область'
  if (name === 'санкт-петербург') return 'Ленинградская область'
  return ''
}

function normalizeFilters(saved) {
  const values = {...defaults, ...saved}
  for (const field of ['profession', 'skills', 'salary', 'city']) {
    values[field] = String(values[field] ?? '')
  }
  if (!['Офис', 'Гибрид', 'Удалённо'].includes(values.format)) values.format = 'any'
  values.includeRegion = values.includeRegion === true && Boolean(regionForCity(values.city))
  values.advanced = {...saved?.advanced}
  if (values.aiApplied) {
    // Once the user changes a filter manually, AI no longer owns its value.
    values.aiApplied = Object.fromEntries(Object.entries(values.aiApplied)
      .filter(([key, value]) => savedFilterValue(values, key) === value))
  }
  return values
}

export function readFilters(storage = localStorage) {
  try { return normalizeFilters(JSON.parse(storage.getItem(STORAGE_KEY))) }
  catch { return normalizeFilters({}) }
}

export function saveFilters(filters, storage = localStorage) {
  const values = normalizeFilters(filters)
  storage.setItem(STORAGE_KEY, JSON.stringify(values))
  return values
}

export function resetFilters(filters) {
  const advanced = {...filters.advanced}
  for (const field of advancedFields) advanced[field.key] = 'any'
  return {...filters, ...defaults, apiEnabled: filters.apiEnabled, advanced}
}

export function filterParams(filters) {
  const params = new URLSearchParams({
    profession: filters.profession.trim(), skills: filters.skills.trim(),
    city: filters.city.trim(), work_format: filters.format,
  })
  const salary = Number(filters.salary.replace(/\D/g, ''))
  if (salary > 0) params.set('salary_min', String(salary))
  if (filters.includeRegion && regionForCity(filters.city)) params.set('include_region', 'true')
  for (const field of advancedFields) {
    const value = advancedValue(field, filters)
    if (value !== 'any') params.set(field.key, value)
  }
  return params
}

export function activeFilterCount(filters) {
  const params = filterParams(filters)
  // The source uses the skills query only when no profession is supplied.
  if (params.get('profession')) params.delete('skills')
  return [...params.entries()]
    .filter(([key, value]) => value && !(key === 'work_format' && value === 'any')).length
}
