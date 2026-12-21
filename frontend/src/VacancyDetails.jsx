import {memo, useEffect, useRef, useState} from 'react'
import {ArrowUpRight, BriefcaseBusiness, CalendarDays, ChevronDown, Clock3, MapPinned, Timer} from 'lucide-react'
import {fetchSourceJson} from './sourceRequest.js'
import {shiftLabels, workFormat} from './workFacts.js'

function stripMarkup(value) {
  // Source descriptions may contain HTML. Read only text from an inert fragment.
  const template = document.createElement('template')
  template.innerHTML = value
  const fragment = template.content
  fragment.querySelectorAll('script, style, template').forEach(node => node.remove())
  fragment.querySelectorAll('li').forEach(node => {
    if (node.textContent.trim()) node.prepend('• ')
  })
  fragment.querySelectorAll('br, p, div, li, tr').forEach(node => node.after('\n'))
  return fragment.textContent.replace(/\u00a0/g, ' ').replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n').trim()
}

function plainText(value) {
  if (typeof value !== 'string') return ''
  const text = /[<&]/.test(value) ? stripMarkup(value) : value.trim()
  return /^(?:не указан(?:о|а|ы)?[.!]?|unknown|[-—])$/iu.test(text) ? '' : text
}

const years = new Intl.NumberFormat('ru', {style: 'unit', unit: 'year', unitDisplay: 'long'})
function experienceText(value) {
  if (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value.trim()))) {
    const count = Number(value)
    if (count === 0) return 'Без опыта'
    return Number.isInteger(count) && count > 0 ? years.format(count) : ''
  }
  return plainText(value)
}

function joinText(...texts) {
  return [...new Set(texts.filter(Boolean))].join('\n')
}

function originalUrl(value) {
  try {
    const url = new URL(value)
    if (['https:', 'http:'].includes(url.protocol)) return url
  } catch { /* Some older records have no URL. */ }
  return null
}

function addresses(job) {
  if (!job) return []
  return [...(Array.isArray(job.work_addresses) ? job.work_addresses : []), job.work_address].map(plainText)
}

function mergeConditions(base, extra) {
  const merged = {...base}
  for (const [key, value] of Object.entries(extra || {})) {
    const present = key === 'shift' ? shiftLabels(merged.shift).length
      : typeof merged[key] === 'number' || plainText(merged[key])
    if (!present) merged[key] = value
  }
  return merged
}

function WorkFacts({conditions}) {
  const schedule = plainText(conditions.schedule)
  const employment = plainText(conditions.employment)
  const shifts = joinText(...shiftLabels(conditions.shift).map(plainText))
  const facts = [
    [CalendarDays, 'График', workFormat(schedule) ? '' : schedule, 'Не указан'],
    [MapPinned, 'Формат', workFormat(schedule, employment), 'Не указан'],
    [Clock3, 'Занятость', workFormat(employment) ? '' : employment, 'Не указана'],
    [BriefcaseBusiness, 'Опыт', experienceText(conditions.experience_years ?? conditions.experience), 'Не указан'],
  ]
  if (shifts) facts.push([Timer, 'Смена', shifts])
  return <dl className="card-facts">
    {facts.map(([Icon, label, text, unknown]) =>
      <div key={label}>
        <dt><Icon aria-hidden="true"/>{label}</dt>
        <dd className={text ? undefined : 'unspecified'}>{text || unknown}</dd>
      </div>)}
  </dl>
}

export default memo(function VacancyDetails({job, apiUrl, onLoaded, onOpen}) {
  const [open, setOpen] = useState(false)
  const [extra, setExtra] = useState(null), [status, setStatus] = useState('idle')
  const request = useRef(null)
  useEffect(() => () => request.current?.abort(), [])
  const url = originalUrl(job.url)
  const conditions = mergeConditions(job.work_conditions, extra?.work_conditions)
  const address = joinText(...addresses(job), ...addresses(extra))

  async function toggle() {
    setOpen(!open)
    if (!open) onOpen(job)
    if (open || extra || request.current || !url || !['trudvsem.ru', 'www.trudvsem.ru'].includes(url.hostname)) return
    // Salary, city or schedule alone are a shortlist entry. Source prose is already usable.
    if ([conditions.duty, conditions.description, conditions.requirements, conditions.qualification,
      conditions.conditions, conditions.terms].some(value => plainText(value))) return
    const ids = url.pathname.match(/^\/vacancy\/card\/([\w-]{1,64})\/([\w-]{1,64})\/?$/)
    if (!ids) return
    const controller = new AbortController()
    request.current = controller
    setStatus('loading')
    try {
      const item = await fetchSourceJson(`${apiUrl}/api/vacancies/${ids[1]}/${ids[2]}`, controller.signal)
      if (item.id !== job.id) throw new Error()
      if (!controller.signal.aborted) {
        setExtra(item)
        setStatus('ready')
        const merged = mergeConditions(conditions, item.work_conditions)
        onLoaded(job.id, {
          schedule: item.work_conditions?.schedule || conditions.schedule,
          employment: item.work_conditions?.employment || conditions.employment,
        }, merged)
      }
    } catch {
      if (!controller.signal.aborted) setStatus('error')
    } finally {
      request.current = null
    }
  }
  // Some publishers put explicitly labelled working conditions in the qualification field.
  const qualification = open ? plainText(conditions.qualification) : ''
  const labelledTerms = qualification.match(/^условия(?:\s+работы)?\s*:\s*([\s\S]*)$/iu)
  const rows = open ? [
    ['Должностные обязанности', plainText(conditions.duty)],
    ['Место работы', address || plainText(extra?.city || job.city)],
    ['Описание', plainText(conditions.description)],
    ['Требования', joinText(plainText(conditions.requirements), labelledTerms ? '' : qualification)],
    ['Образование', plainText(conditions.required_education) || plainText(conditions.education)],
    ['Опыт', experienceText(conditions.experience_years ?? conditions.experience)],
    ['График', plainText(conditions.schedule)],
    ['Занятость', plainText(conditions.employment)],
    ['Условия', joinText(plainText(conditions.conditions), plainText(conditions.terms), labelledTerms?.[1])],
  ].filter(([, text]) => text) : []
  return <>
    <WorkFacts conditions={conditions}/>
    <div className="vacancy-details">
      <button type="button" aria-expanded={open} aria-controls="vacancy-description" onClick={toggle}>
        Подробнее о вакансии <ChevronDown aria-hidden="true"/>
      </button>
      <div id="vacancy-description" className="details-body" hidden={!open} tabIndex={0} role="region" aria-label="Подробности вакансии">
        {open && url && <a className="original-vacancy" href={url.href} target="_blank" rel="noopener noreferrer">
          Открыть вакансию на «Работе России» <ArrowUpRight aria-hidden="true"/>
        </a>}
        {open && (rows.length ? <dl>{rows.map(([label, text]) =>
          <div key={label}><dt>{label}</dt><dd>{text}</dd></div>
        )}</dl> : status !== 'loading' && status !== 'error' && <p>Дополнительных сведений в ответе нет.</p>)}
        {open && status === 'loading' && <p role="status">Загружаем дополнительные сведения…</p>}
        {open && status === 'error' && <p role="status">Не удалось загрузить дополнительные сведения.</p>}
      </div>
    </div>
  </>
})
