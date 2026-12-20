// Research storage belongs to this browser origin. No network client is used here.
const settingsKey = 'jobpilot.research'
let database

export function settings() {
  try { return JSON.parse(localStorage.getItem(settingsKey)) || {} } catch { return {} }
}
export function enableResearch(enabled) {
  const participant = settings().participant || crypto.randomUUID()
  localStorage.setItem(settingsKey, JSON.stringify({participant, enabled}))
}
function openDatabase() {
  if (!database) database = new Promise((resolve,reject) => {
    const request = indexedDB.open('jobpilot-research', 1)
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('events', {autoIncrement:true})
      store.createIndex('byVacancy',['participant_id','vacancy_id'])
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => { database = null; reject(request.error) }
  })
  return database
}

function clean(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  return value.replace(/<[^>]+>/g,' ').replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+\.\w+|(?:\+?\d[\s().-]*){10,15}|@\w+/gi,' ')
    .replace(/\s+/g,' ').trim() || null
}
export function snapshot(job, conditions = job.work_conditions || {}) {
  const formatValues = [conditions.schedule,conditions.employment].map(v=>String(v || '').trim().toLowerCase().replaceAll('ё','е'))
  const formats = {'Удалённо':['удаленная','удаленная работа','дистанционная работа','дистанционная (удаленная) работа','дистанционная (удаленная работа)'],
    'Офис':['офис','в офисе','работа в офисе'],'Гибрид':['гибрид','гибридный формат','гибридная работа']}
  const format = Object.keys(formats).find(key=>formats[key].some(value=>formatValues.includes(value)))
  return Object.fromEntries(Object.entries({title:job.title,company:job.company,salary_from:job.salary_from,
    salary_to:job.salary_to,currency:job.currency,city:job.city,duty:conditions.duty,description:conditions.description,
    requirements:conditions.requirements,qualification:conditions.qualification,experience:conditions.experience_years ?? conditions.experience,
    education:conditions.required_education ?? conditions.education,schedule:conditions.schedule,
    employment:conditions.employment,work_format:format,source:job.source}).map(([key,value])=>[key,clean(value)]))
}
export function impression(job,params,depth,position) {
  const {participant,enabled} = settings()
  if (!enabled || !participant) return null
  const filters = Object.fromEntries(Object.entries(params).filter(([,v])=>v && v!=='any').map(([k,v])=>[k,clean(v)]))
  return {participant_id:participant,impression_id:crypto.randomUUID(),vacancy_id:job.id,filters,
    search_depth:depth,position,surface:'feed',data_origin:job.data_origin ?? null}
}
export async function appendEvent(type,job,context,conditions) {
  const config = settings()
  if (!config.enabled || !config.participant || (context && context.participant_id !== config.participant)) return
  const time = Date.now()
  const db = await openDatabase()
  if (!settings().enabled || settings().participant !== config.participant) return
  const tx = db.transaction('events','readwrite')
  const store = tx.objectStore('events')
  const add = (kind,ctx,features) => store.add({...ctx,schema_version:1,origin:'research',event_id:crypto.randomUUID(),
    type:kind,time,vacancy:features})
  if (context) add(type,context,snapshot(job,conditions))
  else {
    const lookup = store.index('byVacancy').openCursor([config.participant,job.id],'prev')
    lookup.onsuccess = () => {
      const previous = lookup.result?.value
      const ctx = {participant_id:config.participant,vacancy_id:job.id,impression_id:previous?.impression_id ?? crypto.randomUUID(),
        position:previous?.position ?? null,filters:previous?.filters ?? null,search_depth:previous?.search_depth ?? null,
        surface:type==='restore'?'history':'favorites',data_origin:previous?.data_origin ?? job.data_origin ?? null}
      if (!previous) add('impression',ctx,snapshot(job))
      add(type,ctx,previous?.vacancy ?? snapshot(job))
    }
  }
  await completed(tx)
}
function completed(tx) {
  return new Promise((resolve,reject)=>{tx.oncomplete=resolve; tx.onabort=()=>reject(tx.error || Error('Transaction aborted'))})
}
export async function events() {
  const db = await openDatabase()
  const request = db.transaction('events').objectStore('events').getAll()
  return new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result); request.onerror=()=>reject(request.error)})
}
export async function clearResearch() {
  localStorage.removeItem(settingsKey)
  const db = await openDatabase()
  const tx = db.transaction('events','readwrite')
  tx.objectStore('events').clear()
  await completed(tx)
}
export function legacyRows(history) {
  return history.filter(row=>row.job?.id).map(row=>({schema_version:1,origin:'legacy_history',
    participant_id:null,vacancy_id:row.job.id,time:row.viewedAt ?? null,
    reaction:row.reaction,impression_id:null,position:null,filters:null,data_origin:row.job.data_origin ?? null,vacancy:snapshot(row.job)}))
}
export function downloadRows(name,rows) {
  const timestamp = new Date().toISOString().slice(0,19).replaceAll(':','-') + 'Z'
  const suffix = crypto.randomUUID().slice(-12)
  const url = URL.createObjectURL(new Blob(rows.map(row=>JSON.stringify(row)+'\n'),{type:'application/x-ndjson;charset=utf-8'}))
  const link = document.createElement('a')
  link.href=url; link.download=`${name}-${timestamp}-${suffix}.jsonl`; link.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
}
