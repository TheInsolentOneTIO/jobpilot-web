import test from 'node:test'
import assert from 'node:assert/strict'
import {snapshot,legacyRows} from '../src/research.js'

test('research snapshot whitelists vacancy fields, removes contacts and preserves unknowns and zero experience',()=>{
  const job={id:'a',source:'Работа России',name:'private-name',resume:'private-resume',
    work_conditions:{duty:'Пишите на fixture@example.org',experience_years:0,schedule:'Дистанционная работа'}}
  const features=snapshot(job)
  assert.equal(features.experience,0)
  assert.equal(features.work_format,'Удалённо')
  assert.equal(features.duty,'Пишите на')
  assert.equal(features.shift,null)
  assert.equal(features.salary_from,null)
  assert.ok(!JSON.stringify(features).includes('private'))
  const [legacy]=legacyRows([{job,reaction:'liked',viewedAt:123}])
  assert.deepEqual([legacy.time,legacy.origin,legacy.participant_id,legacy.impression_id],[123,'legacy_history',null,null])
})

test('shift labels stay separate from schedule and are sanitized in both v1 exports',()=>{
  const job = {id:'shift-test', work_conditions:{schedule:'Полный рабочий день',
    shift:['Только дневная смена', null, {name:'private'}, 'По графику сменности fixture@example.org']}}
  const features = snapshot(job)
  assert.equal(features.schedule,'Полный рабочий день')
  assert.deepEqual(features.shift,['Только дневная смена','По графику сменности'])
  assert.equal(features.work_format, null)
  const [legacy]=legacyRows([{job,reaction:'skipped',viewedAt:123}])
  assert.equal(legacy.schema_version,1)
  assert.deepEqual(legacy.vacancy.shift,features.shift)
  assert.deepEqual(snapshot(job,{shift:[]}).shift,[])
  assert.equal(snapshot(job,{shift:'5/2'}).shift,null)
})
