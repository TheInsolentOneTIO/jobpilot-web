import {useEffect, useRef, useState} from 'react'
import {previewRows, selectedChanges} from './resumeFields'
import {readFilters} from './filters'

const formats = {pdf:'application/pdf', docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document', txt:'text/plain'}
const limit = 16000

export default function ResumeAssistant({apiUrl, onApply, notify}) {
  const [token, setToken] = useState(''), [consent, setConsent] = useState(false)
  const [file, setFile] = useState(null), [text, setText] = useState('')
  const [status, setStatus] = useState(''), [busy, setBusy] = useState(false)
  const [rows, setRows] = useState(null), [scope, setScope] = useState('all')
  const active = useRef(null), picker = useRef(null)
  useEffect(() => () => { active.current?.abort(); active.current = null }, [])

  function choose(chosen) {
    if (active.current || !chosen) return
    setStatus(''); setRows(null)
    if (!formats[chosen.name.split('.').pop().toLowerCase()] || chosen.size > 2*1024*1024 || !chosen.size) {
      setFile(null); setStatus('Выберите непустой PDF, DOCX или TXT до 2 МБ.'); return
    }
    setFile(chosen); setText('')
  }
  function cancel() {
    active.current?.abort(); active.current = null
    setBusy(false); setStatus('Отменено')
  }
  async function request(action) {
    if (active.current || !token || !consent) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true); setRows(null); setStatus(action === 'extract' ? 'Читаем документ…' : 'Анализируем резюме…')
    const extracting = action === 'extract'
    const deadline = setTimeout(() => controller.abort(), 55000)
    try {
      const response = await fetch(apiUrl + '/api/resume/' + action, {method:'POST', signal:controller.signal,
        cache:'no-store', headers:{'Content-Type':extracting ? formats[file.name.split('.').pop().toLowerCase()] : 'text/plain',
          'X-Test-Token':token, 'X-Fictional-Consent':'yes'}, body:extracting ? file : text})
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw Error(typeof data.detail === 'string' ? data.detail :
        response.status === 429 ? 'Достигнут лимит. Повторите позже.' : 'Сервис анализа недоступен.')
      if (active.current !== controller) return
      if (extracting) {
        setText(data.text); setFile(null); setStatus('Текст извлечён. Проверьте его перед отправкой.')
      } else {
        setRows(previewRows(data, readFilters())); setScope('all'); setStatus('Анализ завершён')
        notify('Резюме успешно проанализировано')
      }
    } catch (error) {
      if (active.current === controller) setStatus(error.name === 'AbortError' ? 'Время ожидания истекло.' :
        error instanceof TypeError ? 'Не удалось получить ответ сервера.' : error.message)
    } finally {
      clearTimeout(deadline)
      if (active.current === controller) { active.current = null; setBusy(false) }
    }
  }
  const changes = selectedChanges(rows || [], scope)
  const canApply = Object.values(changes).some(group => Object.keys(group).length)
  function edit(group, name, patch) {
    setRows(current => current.map(row => row.group === group && row.name === name ? {...row, ...patch} : row))
  }
  function apply(event) {
    event.preventDefault()
    if (onApply(changes)) { setRows(null); setStatus('Выбранные изменения сохранены') }
  }
  return <details className="resume-assistant"><summary>Умное заполнение профиля</summary>
    <p>Закрытая проверка с вымышленными резюме. Z.ai предложит данные профиля и фильтры. Вы решаете, что сохранить.</p>
    <fieldset disabled={busy}>
      <label>Код доступа к тесту<input type="password" autoComplete="off" value={token} onChange={e => setToken(e.target.value)}/></label>
      <div className="resume-drop" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); choose(e.dataTransfer.files[0]) }}>
        <button type="button" onClick={() => picker.current.click()}>Выбрать файл</button>
        <span>{file ? file.name : 'или перетащите PDF, DOCX, TXT до 2 МБ'}</span>
        <input hidden ref={picker} type="file" accept=".pdf,.docx,.txt" onChange={e => { choose(e.target.files[0]); e.target.value='' }}/>
        {file && <button type="button" onClick={() => {setFile(null); setStatus('')}}>Убрать файл</button>}
      </div>
      <label>Текст резюме<textarea rows={5} maxLength={limit} value={text} placeholder="Вставьте вымышленное резюме или извлеките текст из файла"
        onChange={e => {setText(e.target.value); setFile(null); setRows(null); setStatus('')}}/></label>
      <label className="resume-check"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)}/>
        Использую вымышленное резюме и разрешаю отправить проверенный текст в Z.ai.</label>
      {file ? <button disabled={!token || !consent} onClick={() => request('extract')}>Извлечь текст</button>
        : <button disabled={!token || !consent || text.trim().length < 10} onClick={() => request('analyze')}>Отправить на анализ</button>}
    </fieldset>
    {busy && <button onClick={cancel}>Отменить</button>}
    <p role="status">{status}</p>
    {rows && <form className="resume-preview" onSubmit={apply}>
      <h3>Проверка результата</h3>
      {rows.length === 0 ? <p>В тексте не нашлось сведений для заполнения.</p> : <>
        <label>Что применить<select value={scope} onChange={e => setScope(e.target.value)}>
          <option value="all">Профиль и фильтры</option><option value="profile">Только профиль</option><option value="filters">Только фильтры</option>
        </select></label>
        {['profile','filters'].filter(group => scope === 'all' || scope === group).map(group => <fieldset key={group}>
          <legend>{group === 'profile' ? 'Факты из резюме' : 'Предлагаемые фильтры'}</legend>
          {!rows.some(row => row.group === group) && <p>Подтверждённых данных нет.</p>}
          {rows.filter(row => row.group === group).map(row => <div className="resume-row" key={row.name}>
            <label className="resume-check"><input type="checkbox" checked={row.selected} onChange={e => edit(group,row.name,{selected:e.target.checked})}/>{row.label}</label>
            {row.reset ? <small>Снять прежнюю рекомендацию «{row.previousLabel}». В этом анализе она отсутствует.</small>
              : row.options ? <select disabled={!row.selected} aria-label={row.label} value={row.value} onChange={e => edit(group,row.name,{value:e.target.value})}>
              {row.options.map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select>
              : row.multiline ? <textarea rows={2} disabled={!row.selected} aria-label={row.label} value={row.value}
                maxLength={1500} onChange={e => edit(group,row.name,{value:e.target.value})}/>
              : <input type={row.type || 'text'} min={row.type === 'number' ? 1 : undefined}
                max={row.name === 'age' ? 120 : row.name === 'salary' ? 100000000 : undefined}
                disabled={!row.selected} aria-label={row.label} value={row.value} maxLength={row.max || 1500}
                onChange={e => edit(group,row.name,{value:e.target.value})}/>}
            {row.evidence && <small>Из резюме: «{row.evidence}»</small>}
          </div>)}
        </fieldset>)}
        <button disabled={!canApply}>Применить выбранное</button>
      </>}
    </form>}
  </details>
}
