import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {appendEvent, impression} from './research'
import { createRoot } from 'react-dom/client'
import { ArrowLeft, ArrowRight, Building2, MapPin, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { claimDecision, collapseConsecutive, isViewed, migrateViewed, swipeDecision, uniqueUnseen, vacancyKeys } from './vacancyIdentity'
import {cachedCards, feedCacheKey, readFeedCache, saveFeedPage, sourceCacheKey} from './feedCache'
import { createSearchProgress, searchPages } from './searchPages'
import { logFeedDecision } from './feedDiagnostic'
import VacancyDetails from './VacancyDetails'
import Home from './Home'
import Notifications, {useInbox} from './Notifications.jsx'
import PersonalProfile from './PersonalProfile'
import FilterDrawer from './FilterDrawer'
import ProductSwitcher, {productNames} from './ProductSwitcher'
import { activeFilterCount, filterParams, readFilters, saveFilters } from './filters'
import './styles.css'

const API_URL = (import.meta.env.VITE_API_URL ?? 'http://127.0.0.1:8000').replace(/\/$/, '')
const LIKED_KEY = 'jobpilot.liked'
const SEEN_KEY = 'jobpilot.seen'
const HISTORY_KEY = 'jobpilot.history'
const nav = [
  ['home', 'Главная', 'home'], ['feed', 'Лента', 'feed'], ['liked', 'Понравившиеся', 'heart'],
  ['history', 'История', 'history'], ['notifications', 'Уведомления', 'bell'],
]
const mobileNav = [...nav, ['profile', 'Профиль', 'user']]

function currentTab() {
  const hash = window.location.hash.slice(1)
  return Object.hasOwn(productNames, hash) || mobileNav.some(([id]) => id === hash) ? hash : 'home'
}

function stored(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback } catch { return fallback } }
function Icon({ name }) { const d = { home: 'm3 10 9-7 9 7v10H3ZM9 20v-7h6v7', feed: 'M4 6h16M4 12h16M4 18h11', heart: 'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.9-8.6a5.5 5.5 0 0 0-.1-7.8Z', send: 'm22 2-7 20-4-9-9-4Z', user: 'M20 21a8 8 0 0 0-16 0M12 13a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z', x: 'M18 6 6 18M6 6l12 12', refresh: 'M20 4v7h-7M4 13a8 8 0 1 0 2-5', history: 'M3 12a9 9 0 1 0 3-6.7M3 4v5h5M12 7v5l3 2', bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4' }; return <svg viewBox="0 0 24 24"><path d={d[name]} /></svg> }
function salary({salary_from, salary_to, currency}) {
  const from = Number(salary_from), to = Number(salary_to)
  const amount = (value) => value.toLocaleString('ru-RU')
  let text
  if (from > 0 && to > 0) text = from === to ? amount(from) : `${amount(from)}–${amount(to)}`
  else if (from > 0) text = `от ${amount(from)}`
  else if (to > 0) text = `до ${amount(to)}`
  else return 'Зарплата не указана'
  const unit = /^(руб\.?|rub|rur)$/i.test(currency?.trim()) ? '₽' : currency
  return [text, unit].filter(Boolean).join(' ')
}
function Empty({ icon, title, text }) { return <div className="empty"><div><Icon name={icon}/></div><h2>{title}</h2><p>{text}</p></div> }

function historyTags(conditions) {
  return [...new Set([conditions?.schedule, conditions?.employment]
    .filter(value => typeof value === 'string').map(value => value.trim()).filter(Boolean))]
}

function App() {
  const inbox = useInbox()
  const unread = inbox.items.filter(item => !item.read).length
  const [tab, setTab] = useState(currentTab)
  const product = tab === 'ai' || tab === 'lab' ? tab : 'home'
  useEffect(() => { document.title = `Prefora ${productNames[product]}` }, [product])
  const [filters, setFilters] = useState(readFilters)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const filterCount = activeFilterCount(filters)
  useEffect(() => {
    function syncTab() {
      setFiltersOpen(false)
      setTab(currentTab())
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', syncTab)
    return () => window.removeEventListener('hashchange', syncTab)
  }, [])
  function navigate(id) { window.location.hash = id }
  function applyFilters(next) {
    const saved = saveFilters(next)
    if (JSON.stringify(saved) !== JSON.stringify(filters)) {
      setFilters(saved)
      if (tab === 'feed') inbox.notify('Фильтры поиска изменены', 'work')
    }
    setFiltersOpen(false)
  }
  const [liked, setLiked] = useState(() => stored(LIKED_KEY, [])), [seen, setSeen] = useState(() => stored(SEEN_KEY, [])), [history, setHistory] = useState(() => stored(HISTORY_KEY, [])), [selected, setSelected] = useState([])
  const [jobs, setJobs] = useState([]), [index, setIndex] = useState(0), [status, setStatus] = useState('idle'), [loading, setLoading] = useState(false), [stats, setStats] = useState(createSearchProgress)
  const [slow, setSlow] = useState(false)
  const [snapshot, setSnapshot] = useState(null)
  const searchRun = useRef(null)
  const previousResults = useRef(null)
  const loadedTags = useRef(null)
  const activeImpression = useRef(null)
  const rememberDetails = useCallback((id, conditions, merged) => {
    loadedTags.current = {id, tags: historyTags(conditions), merged}
  }, [])
  const pointer = useRef(null); const decisionLocked = useRef(false); const exitTimer = useRef(null); const requestSequence = useRef(0); const requestController = useRef(null); const reloadAfterClear = useRef(false)
  const [outgoing, setOutgoing] = useState(null), [motion, setMotion] = useState({x: 0, y: 0, dragging: false, exiting: false})
  const likedIds = useMemo(() => new Set(liked.map((job) => job.id)), [liked]); const seenRef = useRef(null); if (!seenRef.current) seenRef.current = migrateViewed(seen, history, liked); const likedRef = useRef(liked); likedRef.current = liked
  const upcoming = useMemo(() => {
    const cards = []
    for (const job of jobs) {
      if (!isViewed(seenRef.current, job)) cards.push(job)
      if (cards.length === 4) break
    }
    return cards
  }, [jobs, seen])
  const current = upcoming[0]
  useLayoutEffect(() => {
    if (tab === 'feed' && !outgoing && index > 0) window.scrollTo(0, 0)
  }, [tab, outgoing, index])
  function record(type,job,context) {
    if (!context && type !== 'restore' && type !== 'remove') return
    const extra = loadedTags.current?.id === job.id ? loadedTags.current.merged : undefined
    void appendEvent(type,job,context,extra).catch(()=>inbox.notify('Не удалось записать исследовательское событие'))
  }
  useLayoutEffect(()=>{
    function observe() {
      const run=searchRun.current
      if (!current || tab !== 'feed' || outgoing || !run || filtersOpen || document.hidden) return
      if (activeImpression.current?.vacancy_id === current.id) return
      const ctx=impression(current,run.params,run.depth,index+1)
      activeImpression.current=ctx
      if (ctx) record('impression',current,ctx)
    }
    observe()
    document.addEventListener('visibilitychange',observe)
    return ()=>document.removeEventListener('visibilitychange',observe)
  },[current,tab,outgoing,index,filtersOpen])
  useEffect(() => localStorage.setItem(LIKED_KEY, JSON.stringify(liked)), [liked]); useEffect(() => localStorage.setItem(SEEN_KEY, JSON.stringify(seen)), [seen]); useEffect(() => localStorage.setItem(HISTORY_KEY, JSON.stringify(history)), [history])
  useEffect(() => () => clearTimeout(exitTimer.current), [])
  useEffect(() => { if (!outgoing) decisionLocked.current = false }, [index, outgoing])
  useEffect(() => { if (tab !== 'feed' && pointer.current) { pointer.current = null; setMotion({x: 0, y: 0, dragging: false, exiting: false}) } }, [tab])
  function load() {
    if (requestController.current) return
    clearTimeout(searchRun.current?.retryTimer)
    loadedTags.current = null
    activeImpression.current = null
    searchRun.current = null
    setStats(createSearchProgress())
    setSnapshot(null)
    setIndex(0)
    setJobs([])
    if (!filters.apiEnabled) { setStatus('disabled'); return }
    // Keep bundle boundaries stable while decisions are made on pages already shown.
    const params = Object.fromEntries(filterParams(filters))
    searchRun.current = {
      params, depth: filters.searchDepth, progress: createSearchProgress(),
      initiallySeen: new Set(seenRef.current), initiallyLiked: likedRef.current,
      key:feedCacheKey(API_URL, params, filters.searchDepth), cachedPages:[], fallback:[],
    }
    const run = searchRun.current
    const sourceKey = 'prefora.lastVacancySource:' + API_URL
    const hintController = new AbortController()
    run.hintController = hintController
    async function restoreCache() {
      let info
      try {
        const signal = AbortSignal.any([hintController.signal, AbortSignal.timeout(1000)])
        const response = await fetch(API_URL + '/api/vacancy-source', {signal, cache:'no-store'})
        if (!response.ok) throw new Error()
        info = await response.json()
      } catch {
        info = stored(sourceKey, null)
      }
      if (searchRun.current !== run || run.progress.nextPage) return
      setSnapshot(info?.mode === 'sqlite' ? info : null)
      const cacheKey = sourceCacheKey(run.key, info)
      const pages = await readFeedCache(cacheKey)
      if (searchRun.current !== run || run.progress.done) return
      if (run.pageKey && run.pageKey !== cacheKey) return
      run.restoredKey = cacheKey
      run.cachedPages = pages
      publishCards(run)
    }
    void restoreCache().catch(()=>{})
    void resumeSearch()
  }
  function publishCards(run, keepCurrent = true) {
    const {progress} = run
    const saved = progress.done ? [] : run.cachedPages.slice(progress.nextPage).flatMap(page=>page ? cachedCards(page) : [])
    const available = uniqueUnseen([...progress.items, ...run.fallback, ...saved], run.initiallySeen, run.initiallyLiked)
    const next = collapseConsecutive(available)
    setJobs(previous => {
      const front = previous.find(job=>!isViewed(seenRef.current,job))
      if (!front || !keepCurrent) return next
      // Keep the visible card's fields and origin stable, even during a swipe.
      const keys = new Set(vacancyKeys(front))
      const replacement = next.find(job=>vacancyKeys(job).some(key=>keys.has(key)))
      for (const key of replacement ? vacancyKeys(replacement) : []) keys.add(key)
      const pinned = replacement ? {...front, members:replacement.members,
        alternatives:replacement.alternatives} : front
      return [pinned, ...next.filter(job=>!vacancyKeys(job).some(key=>keys.has(key)))]
    })
  }
  async function resumeSearch() {
    const run = searchRun.current
    if (!run || requestController.current) return
    clearTimeout(run.retryTimer)
    const controller = new AbortController()
    requestController.current = controller
    const requestId = ++requestSequence.current
    setStatus('ready')
    setLoading(true)
    setSlow(false)
    let slowTimer
    try {
      const result = await searchPages(API_URL, run.params, run.depth, controller.signal, fetch, {
        progress: run.progress,
        onRequest() {
          clearTimeout(slowTimer)
          setSlow(false)
          slowTimer = setTimeout(()=>{ if (!controller.signal.aborted) setSlow(true) },3000)
        },
        onFallback(page) {
          if (requestId !== requestSequence.current) return
          run.fallback = cachedCards(page)
          publishCards(run)
        },
        onPage(progress, page) {
          if (requestId !== requestSequence.current) return
          run.fallback = []
          run.pageKey = sourceCacheKey(run.key,page.snapshot)
          const sameSource = !run.restoredKey || run.restoredKey === run.pageKey
          if (!sameSource) {
            run.cachedPages = []
            run.restoredKey = null
          }
          setSnapshot(page.snapshot ?? null)
          try { localStorage.setItem('prefora.lastVacancySource:' + API_URL, JSON.stringify(page.snapshot ?? {mode:'api'})) }
          catch { /* The current search still works when browser storage is full. */ }
          setStats({...progress})
          publishCards(run, sameSource)
          void saveFeedPage(run.pageKey, progress.nextPage-1, page, progress.done).catch(()=>{})
          if (page.data_origin === 'cache') run.usedCache = true
          if (progress.done && !run.usedCache) {
            // Compare complete searches in this tab only. A first result is our baseline.
            const ids = new Set(progress.items.map(job => job.id))
            const previous = previousResults.current
            const mode = page.snapshot?.mode ?? 'api'
            if (previous?.key === run.key && previous.mode === mode &&
                progress.items.some(job => !previous.ids.has(job.id) && !isViewed(seenRef.current, job))) {
              inbox.notify('В ленте появились новые вакансии по вашим фильтрам', 'work')
            }
            previousResults.current = {key:run.key, mode, ids}
          }
        },
      })
      if (requestId === requestSequence.current && result.failedPage !== null) {
        if (result.failedPage === 0 && result.status === 503) {
          // A cold server may still be recovering its snapshot. Keep manual retry available.
          const delay = [7000, 20000][run.retries ?? 0]
          if (delay) {
            run.retries = (run.retries ?? 0) + 1
            setStatus('retrying')
            run.retryTimer = setTimeout(() => {
              if (searchRun.current === run) void resumeSearch()
            }, delay)
          } else setStatus('unavailable')
        } else setStatus('source-error')
      }
    } catch {
      if (!controller.signal.aborted && requestId === requestSequence.current) setStatus('source-error')
    } finally {
      clearTimeout(slowTimer)
      if (requestController.current === controller) {
        requestController.current = null
        setLoading(false)
        setSlow(false)
      }
    }
  }
  useEffect(() => { if (tab !== 'feed') return; load(); return () => { clearTimeout(searchRun.current?.retryTimer); searchRun.current?.hintController?.abort(); searchRun.current = null; activeImpression.current = null; requestSequence.current += 1; requestController.current?.abort(); requestController.current = null; setLoading(false) } }, [tab, filters])
  useEffect(() => { if (reloadAfterClear.current) { reloadAfterClear.current = false; if (tab === 'feed') load() } }, [liked, seen, history])
  function decide(like) {
    if (!current) return
    const details = loadedTags.current?.id === current.id ? loadedTags.current : null
    const shift = details?.merged.shift
    const saved = shift?.length ? {...current, work_conditions: {...current.work_conditions, shift}} : current
    const reaction = like ? 'liked' : 'skipped'
    record(like?'like':'skip',current,activeImpression.current)
    activeImpression.current=null
    if (like) setLiked((all) => likedIds.has(current.id) ? all : [...all, saved])
    const viewed = [...seenRef.current]
    localStorage.setItem(SEEN_KEY, JSON.stringify(viewed))
    setSeen(viewed)
    const tags = details?.tags ?? historyTags(current.work_conditions)
    const entry = {job: saved, reaction, tags, viewedAt: Date.now()}
    setHistory((entries) => [entry, ...entries.filter((item) => item.job.id !== current.id)])
    setIndex((i) => i + 1)
  }
  function restoreToLiked(entry) { record('restore',entry.job); setLiked((all) => likedIds.has(entry.job.id) ? all : [...all, entry.job]); setHistory((entries) => entries.map((item) => item.job.id === entry.job.id ? {...item, reaction: 'liked'} : item)) }
  function clearHistoryAndFavorites() {
    if (!window.confirm('Очистить историю и избранное? Профиль и фильтры сохранятся.')) return
    requestSequence.current += 1
    reloadAfterClear.current = true
    clearTimeout(exitTimer.current)
    pointer.current = null; decisionLocked.current = false
    setOutgoing(null); setMotion({x: 0, y: 0, dragging: false, exiting: false})
    seenRef.current = new Set()
    setLiked([]); setSeen([]); setHistory([]); setSelected([])
    localStorage.removeItem(LIKED_KEY); localStorage.removeItem(SEEN_KEY); localStorage.removeItem(HISTORY_KEY)
  }
  function animateDecision(like, from = motion) {
    if (!claimDecision(decisionLocked, seenRef.current, current)) return
    void logFeedDecision(current, index)
    pointer.current = null
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      decide(like)
      setMotion({x: 0, y: 0, dragging: false, exiting: false})
      return
    }
    setOutgoing(current)
    setMotion({x: (like ? 1 : -1) * (window.innerWidth + 300), y: from.y, dragging: false, exiting: true})
    decide(like)
    exitTimer.current = setTimeout(() => {
      setOutgoing(null)
      setMotion({x: 0, y: 0, dragging: false, exiting: false})
    }, 300)
  }
  function pointerDown(event) {
    if (decisionLocked.current || !event.isPrimary || event.button !== 0 || event.target.closest('a, button, input, select, textarea, summary, details, .vacancy-details')) return
    pointer.current = {id: event.pointerId, jobId: current?.id, x: event.clientX, y: event.clientY, dragging: false}
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  function pointerMove(event) {
    const start = pointer.current
    if (!start || start.id !== event.pointerId || decisionLocked.current) return
    const x = event.clientX - start.x, y = event.clientY - start.y
    if (!start.dragging) {
      if (Math.abs(y) > 8 && Math.abs(y) > Math.abs(x)) { pointer.current = null; return }
      if (Math.abs(x) <= 8 || Math.abs(x) <= Math.abs(y)) return
      start.dragging = true
    }
    setMotion({x, y, dragging: true, exiting: false})
  }
  function pointerUp(event) {
    const start = pointer.current
    if (!start || start.id !== event.pointerId) return
    pointer.current = null
    const x = event.clientX - start.x, y = event.clientY - start.y
    const decision = swipeDecision(start, event.clientX)
    if (decision !== null && start.jobId === current?.id) animateDecision(decision, {x, y})
    else setMotion({x: 0, y: 0, dragging: false, exiting: false})
  }
  function cancelPointer(event) {
    if (!pointer.current || pointer.current.id !== event.pointerId) return
    pointer.current = null
    setMotion({x: 0, y: 0, dragging: false, exiting: false})
  }
  const displayedJob = outgoing || current
  const searchSummary = [
    stats.exhausted && stats.checkedTotal < filters.searchDepth &&
      (stats.availableTotal == null ? 'Выдача источника закончилась.' : `Выдача источника закончилась. Всего по запросу: ${stats.availableTotal}.`),
    `Проверено вакансий: ${stats.checkedTotal} из ${filters.searchDepth}. Совпадений: ${stats.matchedTotal}.`,
    stats.sourceTotal !== stats.checkedTotal && `Получено записей от источника: ${stats.sourceTotal}.`,
  ].filter(Boolean).join(' ')
  const behind = outgoing ? upcoming.slice(0, 3) : upcoming.slice(1)
  const cardStyle = {transform: `translate3d(${motion.x}px, ${motion.y}px, 0) rotate(${Math.max(-12, Math.min(12, motion.x / 20))}deg)`}
  if (product !== 'home') return <div className="product-placeholder"><ProductSwitcher key={product} product={product}/></div>
  return <div className="app"><div className="product-mobile"><ProductSwitcher product={product}/></div><aside><ProductSwitcher product={product}/><p>Найдите работу, которая вам подходит.</p><Nav items={nav} tab={tab} setTab={navigate} count={liked.length} unread={unread}/><button className={tab === 'profile' ? 'profile-nav active' : 'profile-nav'} aria-current={tab === 'profile' ? 'page' : undefined} onClick={() => navigate('profile')}><Icon name="user"/><span>Профиль</span></button></aside><main className={tab === 'feed' ? 'feed-main' : undefined}>
    {tab === 'home' && <Home onFeed={() => navigate('feed')} onProfile={() => navigate('profile')}/>}
    {tab === 'feed' && <section className="feed">
      <header className="feed-header">
        <h1>Лента вакансий</h1>
        <div className="feed-tools">
          <button className="feed-filters" aria-haspopup="dialog" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(true)}>
            <SlidersHorizontal aria-hidden="true"/>Фильтры{filterCount > 0 && <b aria-label={`Активных фильтров: ${filterCount}`}>{filterCount}</b>}
          </button>
          <button className="feed-refresh" onClick={load} disabled={Boolean(outgoing) || loading} aria-label="Обновить ленту"><RefreshCw aria-hidden="true"/><span>Обновить</span></button>
        </div>
      </header>
      <div className="feed-stage">
        {snapshot && <p className="feed-cache-note">Локальная база · {snapshot.regions.join(', ')} · {snapshot.updated_at ? 'Данные на ' + new Date(snapshot.updated_at).toLocaleDateString('ru-RU') : 'Дата выгрузки неизвестна'}</p>}
        {status === 'disabled' && <div className="state"><b>API отключён</b><span>Чтобы загрузить вакансии, включите источник «Работа России» в фильтрах.</span></div>}
        {loading && !displayedJob && <div className="state loading-state" role="status"><span className="loading-star" aria-hidden="true">✦</span><span>{slow ? 'Источник вакансий отвечает дольше обычного' : 'Ищем актуальные вакансии…'}</span></div>}
        {['source-error','retrying','unavailable'].includes(status) && <div className="source-error feed-load-error">
          <span role="status">{status === 'retrying' ? 'Сервер вакансий временно недоступен. Повторим загрузку автоматически.'
            : status === 'unavailable' ? 'Сервер вакансий недоступен. Попробуйте позже.'
            : stats.checkedTotal > 0 ? `Часть вакансий не загрузилась. Проверено: ${stats.checkedTotal} из ${filters.searchDepth}.` : 'Не удалось загрузить вакансии.'}</span>
          <button type="button" onClick={resumeSearch}>Повторить загрузку</button>
        </div>}
        {displayedJob && <div className="card-stack">
          {behind.map((job, i) => <div key={`back-${job.id}`} className="card-back" aria-hidden="true"
            style={{'--depth': outgoing ? i : i + 1, zIndex: -i - 1}}/>)}
          <article key={displayedJob.id} className={`card${motion.dragging ? ' dragging' : ''}${motion.exiting ? ' exiting' : ''}`} style={cardStyle} aria-labelledby="vacancy-title" tabIndex={0}
            onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={cancelPointer} onLostPointerCapture={cancelPointer}>
            {(displayedJob.source || displayedJob.data_updated_at) && <div className="card-context">
              {displayedJob.source && <span>{displayedJob.source}</span>}
              {displayedJob.data_updated_at && <p className="feed-cache-note">
                {displayedJob.data_origin === 'cache' ? 'Из кеша · ' : ''}Обновлено {new Date(displayedJob.data_updated_at).toLocaleString('ru-RU')}
              </p>}
            </div>}
            <h2 id="vacancy-title">{displayedJob.title}</h2>
            <p className={displayedJob.salary_from || displayedJob.salary_to ? 'card-salary' : 'card-salary unspecified'}>{salary(displayedJob)}</p>
            <div className="card-location">
              <span><Building2 aria-hidden="true"/>{displayedJob.company || 'Компания не указана'}</span>
              <span><MapPin aria-hidden="true"/>{displayedJob.city || 'Город не указан'}</span>
            </div>
            {(displayedJob.members?.length > 1 || displayedJob.alternatives?.length > 0) && <details className="group-links">
              <summary>Похожие объявления</summary>
              {[...(displayedJob.members || []).slice(1), ...(displayedJob.alternatives || []).flatMap((item) => item.members?.length ? item.members : [item])].map((item, i) => item.url && <a key={`${item.source}-${item.id}-${i}`} href={item.url} target="_blank" rel="noreferrer">Объявление {i + 2} ↗</a>)}
            </details>}
            <VacancyDetails job={displayedJob} apiUrl={API_URL} onLoaded={rememberDetails}
              onOpen={job=>{if(activeImpression.current?.vacancy_id===job.id) record('details_open',job,activeImpression.current)}}/>
          </article>
        </div>}
        {loading && displayedJob && <p className="feed-loading-more" role="status">{slow ? 'Источник вакансий отвечает дольше обычного' : 'Загружаем ещё вакансии…'}</p>}
        {!loading && stats.done && status === 'ready' && !displayedJob && (stats.matchedTotal === 0
          ? <Empty icon="feed" title="Нет вакансий по вашим фильтрам" text={searchSummary + ' Измените условия в панели «Фильтры».'}/>
          : <Empty icon="feed" title="Все найденные вакансии просмотрены" text={searchSummary + ' Измените фильтры или сбросьте историю просмотра.'}/>
        )}
      </div>
      {displayedJob && <div className="decisions">
        <button disabled={Boolean(outgoing)} onClick={() => animateDecision(false)}><ArrowLeft aria-hidden="true"/>Пропустить</button>
        <button disabled={Boolean(outgoing)} onClick={() => animateDecision(true)}>В понравившиеся<ArrowRight aria-hidden="true"/></button>
      </div>}
      {filtersOpen && <FilterDrawer filters={filters} onApply={applyFilters} onClose={() => setFiltersOpen(false)}/>}
    </section>}
    {tab === 'liked' && <section><header><div><em>Ваша подборка</em><h1>Понравившиеся</h1></div></header>{!liked.length ? <Empty icon="heart" title="Здесь появятся ваши находки" text="Ставьте лайк вакансиям в ленте, чтобы вернуться к ним позже."/> : <div className="liked">{liked.map((job) => <article key={job.id}><a className="liked-link" href={job.url} target="_blank" rel="noopener noreferrer"><h2>{job.title}</h2><p>{job.company || 'Компания не указана'} · {job.city || 'Город не указан'}</p><b>{salary(job)}</b></a><button className="remove-liked" type="button" aria-label={`Удалить из понравившихся: ${job.title}`} onClick={() => { record('remove',job); setLiked((all) => all.filter((item) => item.id !== job.id)); setSelected((all) => all.filter((id) => id !== job.id)) }}><Icon name="x"/></button></article>)}</div>}</section>}
    {tab === 'history' && <section><header><div><h1>История</h1><p className="history-intro">Здесь можно вернуться к просмотренным вакансиям.</p></div></header>
      {!history.length ? <Empty icon="history" title="История пока пуста" text="Просмотренные вакансии и ваши реакции появятся здесь."/> :
        <div className="history">{history.map(entry => {
          const {job, reaction} = entry
          const tags = entry.tags ?? historyTags(job.work_conditions)
          return <article key={job.id}>
            <a className="history-link" href={job.url} target="_blank" rel="noopener noreferrer">
              <span className={reaction === 'liked' ? 'reaction is-liked' : 'reaction skipped'}>{reaction === 'liked' ? 'Нравится' : 'Пропущено'}</span>
              <h2>{job.title}</h2><p>{job.company || 'Компания не указана'} · {job.city || 'Город не указан'}</p>
              <b>{salary(job)}</b>
              {tags.length > 0 && <ul className="history-tags" aria-label="Условия работы">{tags.map(tag => <li key={tag}>{tag}</li>)}</ul>}
            </a>
            {reaction === 'skipped' && <button onClick={() => restoreToLiked(entry)}>В понравившиеся</button>}
          </article>
        })}</div>}
    </section>}
    {tab === 'notifications' && <Notifications inbox={inbox}/>}
    {tab === 'responses' && <section><header><div><em>Контроль процесса</em><h1>Отклики</h1></div></header><Empty icon="send" title="Откликов пока нет" text="Выберите вакансии в понравившихся — здесь появится история ваших откликов."/></section>}
    {tab === 'profile' && <PersonalProfile history={history} onClear={clearHistoryAndFavorites} apiUrl={API_URL} applyFilters={applyFilters} notify={inbox.notify}/>}
  </main><nav className="mobile" aria-label="Основная навигация"><Nav items={mobileNav} tab={tab} setTab={navigate} count={liked.length} unread={unread} mobile/></nav></div>
}
function Nav({ items, tab, setTab, count, unread, mobile }) {
  return items.map(([id, label, icon]) => <button key={id} aria-label={label}
    aria-current={tab === id ? 'page' : undefined} className={tab === id ? 'active' : ''}
    onClick={() => setTab(id)}><Icon name={icon}/><span>{mobile && id === 'liked' ? 'Избранное' : label}</span>
    {id === 'liked' && count > 0 && <b>{count}</b>}
    {id === 'notifications' && unread > 0 && <b aria-label={unread + ' непрочитанных'}>{unread}</b>}
  </button>)
}
createRoot(document.getElementById('root')).render(<App />)
