import React from 'react'
import { ArrowRight } from 'lucide-react'
import UpdateJournal from './UpdateJournal'
import './home-profile.css'

export default function Home({ onFeed, onProfile }) {
  return (
    <section className="jp-home" aria-labelledby="home-title">
      <div className="home-lead">
        <h1 id="home-title">Поиск вакансий с Prefora Job</h1>
        <p>Выбирайте вакансии из «Работы России» по городу и условиям работы. Если хотите помочь разработать Prefora AI, включите исследовательский режим в профиле. Он сохраняет ваши оценки в браузере, а вы решаете, передавать ли их для исследования.</p>
        <button type="button" onClick={onFeed}>Перейти к ленте <ArrowRight aria-hidden="true" /></button>
      </div>

      <div className="home-guide">
        <h2>Как пользоваться лентой</h2>
        <dl>
          <div><dt>Настройте поиск</dt><dd>Откройте «Фильтры» прямо в ленте. Оставьте поля пустыми, если у вас пока нет предпочтений.</dd></div>
          <div><dt>Откройте подробности</dt><dd>Под карточкой есть ссылка на объявление, а также обязанности и условия, которые указал работодатель.</dd></div>
          <div><dt>Сохраните подходящее</dt><dd>Смахните вправо, чтобы добавить вакансию в понравившиеся, или влево, чтобы пропустить. Оба решения останутся в истории.</dd></div>
        </dl>
      </div>

      <div className="home-ai">
        <h2>Умное заполнение профиля</h2>
        <p>В закрытом тесте можно разобрать вымышленное резюме, проверить данные и выбрать фильтры поиска. Результаты анализа и сохранения появятся в уведомлениях.</p>
        <button onClick={onProfile}>Открыть профиль</button>
      </div>
      <UpdateJournal/>
      <div className="home-notes">
        <h2>Планы развития</h2>
        <ul>
          <li>Prefora AI — рекомендательная нейросеть, которую мы планируем обучить на оценках вакансий, чтобы персонализировать ленту.</li>
          <li>Prefora Lab — запланированная настольная среда для обучения и тестирования Prefora AI.</li>
        </ul>
      </div>
    </section>
  )
}
