import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_SELECTED, selectRange } from '../src/ui/selection.js'

const ids = ['a', 'b', 'c', 'd', 'e']

test('a range works in both directions and keeps earlier choices', () => {
  assert.deepEqual([...selectRange(new Set(['a']), ids, 'b', 'd')].sort(), ['a', 'b', 'c', 'd'])
  assert.deepEqual([...selectRange(new Set(['e']), ids, 'd', 'b')].sort(), ['b', 'c', 'd', 'e'])
})

test('without a visible start only the clicked item is added', () => {
  assert.deepEqual([...selectRange(new Set(), ids, null, 'c')], ['c'])
  assert.deepEqual([...selectRange(new Set(), ids, 'filtered-out', 'c')], ['c'])
})

test('a range stops at the limit, filling from its start, and leaves the original set alone', () => {
  const many = Array.from({ length: 150 }, (_, i) => 'p' + i)
  const before = new Set(['p149'])
  const next = selectRange(before, many, 'p149', 'p0')
  assert.equal(next.size, MAX_SELECTED)
  assert.ok(next.has('p148') && !next.has('p0'))
  assert.equal(before.size, 1)
})
