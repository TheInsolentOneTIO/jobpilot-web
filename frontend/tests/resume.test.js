import test from 'node:test'
import assert from 'node:assert/strict'
import {mergeSearch, previewRows, selectedChanges} from '../src/resumeFields.js'
import {checkUpdates, markRead, notificationKey, readInbox, recordEvent} from '../src/notifications.js'

test('editable fields and scopes preserve unrelated and unknown legacy settings', () => {
  const rows = previewRows({profile:{name:'Тест', age:25}, filters:{
    city:{value:'Абакан',evidence:'Желаемый город: Абакан'},schedule:{value:'shift',evidence:'Сменная работа'},
  }})
  rows[0].value = 'Псевдоним'
  rows[1].selected = false
  assert.deepEqual(selectedChanges(rows,'profile'), {profile:{name:'Псевдоним'},filters:{}})
  const selected = selectedChanges(rows,'filters')
  assert.deepEqual(selected.profile,{})
  const original = {city:'Москва',includeRegion:true,searchDepth:400,advanced:{physical:'Редко'}}
  assert.deepEqual(mergeSearch(original,selected.filters), {
    city:'Абакан',includeRegion:false,searchDepth:400,advanced:{physical:'Редко',schedule:'shift'},
  })
  assert.equal(selectedChanges(rows,'all').profile.name,'Псевдоним')
})

test('new build events are local, deduplicated, persist as read and stay cleared', () => {
  const storage = new Map()
  const restore = () => readInbox({getItem:key => storage.get(key)})
  const save = inbox => storage.set(notificationKey,JSON.stringify(inbox))
  const notes = [{id:'old',title:'Старое'}]
  save(checkUpdates(restore(),notes))
  assert.equal(restore().items.length,0)
  notes.unshift({id:'release',title:'Новая запись'}, {id:'2026-11-29-local',title:'Черновик'})
  notes.push({id:'archive',title:'Восстановленная историческая запись'})
  const arrived = checkUpdates(restore(),notes)
  assert.deepEqual(arrived.items.map(i=>i.id),['update-release'])
  save(markRead(recordEvent(arrived,'Профиль обновлён','profile'),'update-release'))
  assert.deepEqual(restore().items.map(i=>i.read),[false,true])
  save({...restore(),items:[]})
  assert.equal(checkUpdates(restore(),notes).items.length,0)
})
