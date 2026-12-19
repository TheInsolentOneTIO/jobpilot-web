import test from 'node:test'
import assert from 'node:assert/strict'
import {sourceCacheKey} from '../src/feedCache.js'

test('distinct S3 revisions have separate feed caches even without source dates', () => {
  const local = {mode:'sqlite',updated_at:null,regions:['Москва']}
  const key = info => sourceCacheKey('search',info)
  assert.equal(key(local), JSON.stringify(['search','sqlite',null,['Москва']]))
  assert.notEqual(key({...local,version:'one'}), key({...local,version:'two'}))
})
