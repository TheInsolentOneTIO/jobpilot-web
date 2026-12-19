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
  assert.equal(features.salary_from,null)
  assert.ok(!JSON.stringify(features).includes('private'))
  const [legacy]=legacyRows([{job,reaction:'liked',viewedAt:123}])
  assert.deepEqual([legacy.time,legacy.origin,legacy.participant_id,legacy.impression_id],[123,'legacy_history',null,null])
})
