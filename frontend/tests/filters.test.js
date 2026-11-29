import assert from 'node:assert/strict'
import test from 'node:test'
import {activeFilterCount, advancedFields, filterParams, readFilters, regionForCity, resetFilters, saveFilters} from '../src/filters.js'
import {searchPages} from '../src/searchPages.js'

function storageWith(filters = {}) {
  const values = new Map([['jobpilot.profile', JSON.stringify(filters)]])
  return {getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value)}
}

test('empty and legacy any filters send the original unrestricted query', () => {
  for (const legacy of [{}, {format: 'Любой', advanced: {education: 'Неважно'}}, {city: null}]) {
    const filters = readFilters(storageWith(legacy))
    assert.deepEqual(Object.fromEntries(filterParams(filters)), {profession: '', skills: '', city: '', work_format: 'any'})
    assert.equal(activeFilterCount(filters), 0)
    assert.equal(filters.searchDepth, 100)
  }
})

for (const field of advancedFields) {
  test(field.key + ' sends every supported choice, skips unknown and clears independently', () => {
    for (const [value, russian] of field.options) {
      for (const saved of [value, russian]) {
        const filters = readFilters(storageWith({advanced: {[field.key]: saved}}))
        assert.equal(filterParams(filters).get(field.key), value)
        assert.equal(activeFilterCount(filters), 1)
        assert.equal(filterParams(resetFilters(filters)).has(field.key), false)
      }
    }
    const unknown = readFilters(storageWith({advanced: {[field.key]: 'Другое'}}))
    assert.equal(filterParams(unknown).has(field.key), false)
    assert.equal(activeFilterCount(unknown), 0)
  })
}

test('supported capital and area pairs are explicit, changing city removes the area constraint', () => {
  const storage = storageWith({city: 'г. Москва', includeRegion: true})
  const filters = readFilters(storage)
  assert.equal(filterParams(filters).get('include_region'), 'true')
  assert.equal(regionForCity('  Санкт-Петербург  '), 'Ленинградская область')
  saveFilters({...filters, city: 'Краснодар'}, storage)
  assert.equal(readFilters(storage).includeRegion, false)
  assert.equal(filterParams(readFilters(storage)).has('include_region'), false)
  assert.equal(regionForCity('Московская область'), '')
  assert.equal(regionForCity(''), '')
})

test('saving an unrelated edit retains legacy conditions without inventing an equivalent API value', () => {
  const advanced = {experience: '3+ года', employment: 'Проектная', stress: 'Средний'}
  const storage = storageWith({advanced})
  saveFilters({...readFilters(storage), skills: 'Excel'}, storage)
  const saved = readFilters(storage)
  assert.deepEqual(saved.advanced, advanced)
  assert.deepEqual(Object.fromEntries(filterParams(saved)), {profession: '', skills: 'Excel', city: '', work_format: 'any'})
})

test('reset preserves source selection, unrelated local storage and unverified legacy preferences', () => {
  const storage = storageWith({
    profession: 'Разработчик', skills: 'Python', salary: '100 000 ₽', city: 'Абакан',
    format: 'Офис', apiEnabled: false, searchDepth: 400, advanced: {physical: 'Средняя', schedule: 'Гибкий'},
  })
  for (const key of ['jobpilot.liked', 'jobpilot.history', 'jobpilot.seen']) storage.setItem(key, 'existing data')
  const saved = readFilters(storage)
  assert.equal(activeFilterCount(saved), 5)
  assert.equal(filterParams(saved).get('work_format'), 'Офис')
  assert.equal(filterParams(saved).get('schedule'), 'flexible')
  saveFilters(resetFilters(saved), storage)
  const reset = readFilters(storage)
  assert.equal(activeFilterCount(reset), 0)
  assert.equal(reset.searchDepth, 100)
  assert.equal(reset.apiEnabled, false)
  assert.equal(reset.advanced.physical, 'Средняя')
  for (const key of ['jobpilot.liked', 'jobpilot.history', 'jobpilot.seen']) assert.equal(storage.getItem(key), 'existing data')
})

test('a reloaded search uses the stored constraints and depth on every page', async () => {
  const storage = storageWith()
  saveFilters({...readFilters(storage), profession: 'Экономист', skills: 'Excel', city: 'Москва',
    includeRegion: true, salary: 'от 80 000 ₽', format: 'Удалённо', searchDepth: 200,
    advanced: {experience: '1_3', education: 'higher', employment: 'full', schedule: 'flexible'},
  }, storage)
  const requests = []
  const restored = readFilters(storage)
  await searchPages('https://backend.example', Object.fromEntries(filterParams(restored)), restored.searchDepth, undefined, async url => {
    requests.push(Object.fromEntries(new URL(url).searchParams))
    return new Response(JSON.stringify({items: [], source_total: 50, matched_total: 0, source_errors: []}))
  })
  assert.equal(activeFilterCount(restored), 9)
  assert.deepEqual(requests.map(request => request.page), ['0', '1', '2', '3'])
  for (const request of requests) {
    assert.deepEqual(request, {profession: 'Экономист', skills: 'Excel', city: 'Москва', work_format: 'Удалённо',
      include_region: 'true', salary_min: '80000', experience: '1_3', education: 'higher', employment: 'full',
      schedule: 'flexible', page: request.page, source_limit: '50', per_page: '50'})
  }
})
