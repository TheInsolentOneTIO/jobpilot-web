// Only explicit labels supplied by the source describe a work location.
const formats = {
  'Удалённо': ['удаленная', 'удаленная работа', 'дистанционная работа', 'дистанционная (удаленная) работа', 'дистанционная (удаленная работа)'],
  'Офис': ['офис', 'в офисе', 'работа в офисе'],
  'Гибрид': ['гибрид', 'гибридный формат', 'гибридная работа'],
}

export function workFormat(...values) {
  const labels = values.map(v => String(v || '').trim().toLowerCase().replaceAll('ё', 'е'))
  return Object.keys(formats).find(key => formats[key].some(value => labels.includes(value)))
}

export function shiftLabels(value) {
  return Array.isArray(value) ? value.filter(v => typeof v === 'string' && v.trim()) : []
}
