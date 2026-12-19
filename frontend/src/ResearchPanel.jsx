import {useEffect,useState} from 'react'
import {clearResearch,downloadRows,enableResearch,events,legacyRows,settings} from './research'

export default function ResearchPanel({history}) {
  const [config,setConfig]=useState(settings), [counts,setCounts]=useState([0,0]), [error,setError]=useState('')
  async function refresh() {
    setConfig(settings())
    try {
      const rows=await events()
      setCounts(['like','skip'].map(type=>rows.filter(row=>row.type===type).length))
    } catch { setError('Не удалось прочитать локальный журнал.') }
  }
  useEffect(()=>{
    refresh()
    window.addEventListener('storage',refresh)
    return ()=>window.removeEventListener('storage',refresh)
  },[])
  async function act(action) {
    try { setError(''); await action(); await refresh() }
    catch { setError('Операция с локальным журналом не удалась.') }
  }
  return <details className="research-panel"><summary>Исследовательский режим</summary>
    <p>Здесь можно добровольно собирать оценки вакансий для разработки Prefora AI. Журнал хранится в этом браузере. Вы сами решаете, когда скачать файл и передать его исследователям.</p>
    <label className="resume-check"><input type="checkbox" checked={!!config.enabled}
      onChange={e=>act(()=>enableResearch(e.target.checked))}/>Записывать показы и решения</label>
    {config.participant && <p style={{overflowWrap:'anywhere'}}>ID участника · {config.participant}</p>}
    <p>Решений: {counts[0]+counts[1]} · Нравится: {counts[0]} · Пропущено: {counts[1]}</p>
    <div className="resume-drop">
      <button onClick={()=>act(async()=>downloadRows('prefora-job-events',await events()))}>Экспорт журнала JSONL</button>
      <button onClick={()=>act(()=>downloadRows('prefora-job-history',legacyRows(history)))}>Экспорт истории JSONL</button>
      <button onClick={()=>window.confirm('Удалить исследовательский журнал и ID участника и отключить запись?') && act(clearResearch)}>Очистить исследовательские данные</button>
    </div><p role="status">{error}</p>
  </details>
}
