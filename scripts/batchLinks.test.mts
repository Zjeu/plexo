import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  expandRanges,
  expandWildcard,
  MAX_BATCH_LINKS,
  parseBatchLinks,
  uniqueFileNames
} from '../src/renderer/src/utils/batchLinks.ts'

test('a zero-padded range keeps its width', () => {
  assert.deepEqual(expandRanges('https://x.test/img[08-11].jpg'), [
    'https://x.test/img08.jpg',
    'https://x.test/img09.jpg',
    'https://x.test/img10.jpg',
    'https://x.test/img11.jpg'
  ])
})

test('an unpadded range is not padded', () => {
  assert.deepEqual(expandRanges('https://x.test/a[9-11]'), [
    'https://x.test/a9',
    'https://x.test/a10',
    'https://x.test/a11'
  ])
})

test('two ranges multiply', () => {
  assert.equal(expandRanges('https://x.test/[1-3]/p[1-2].png').length, 6)
})

test('magnet links and backwards ranges are left alone', () => {
  assert.deepEqual(expandRanges('magnet:?xt=urn:btih:abc&dn=[1-3]'), [
    'magnet:?xt=urn:btih:abc&dn=[1-3]'
  ])
  assert.deepEqual(expandRanges('https://x.test/[5-1]'), ['https://x.test/[5-1]'])
})

test('pasted text is split, filtered and de-duplicated', () => {
  const { links, truncated } = parseBatchLinks(
    'https://a.test/1.zip\n\nnot a link\r\nhttps://a.test/1.zip  https://b.test/2.zip\nftp://nope'
  )
  assert.deepEqual(links, ['https://a.test/1.zip', 'https://b.test/2.zip'])
  assert.equal(truncated, false)
})

test('a batch is capped', () => {
  const { links, truncated } = parseBatchLinks(
    `https://x.test/f[1-${MAX_BATCH_LINKS}].bin https://y.test/extra`
  )
  assert.equal(links.length, MAX_BATCH_LINKS)
  assert.equal(truncated, true)
})

test('shared file names get numbered', () => {
  assert.deepEqual(uniqueFileNames(['a.zip', 'a.zip', 'B.txt', 'b.txt', 'noext', 'noext']), [
    'a.zip',
    'a (2).zip',
    'B.txt',
    'b (2).txt',
    'noext',
    'noext (2)'
  ])
})

test('one * is not padded', () => {
  assert.deepEqual(expandWildcard('https://x.test/part*.rar', 8, 11), [
    'https://x.test/part8.rar',
    'https://x.test/part9.rar',
    'https://x.test/part10.rar',
    'https://x.test/part11.rar'
  ])
})

test('the number of stars is the number of digits', () => {
  assert.deepEqual(expandWildcard('https://x.test/part**.rar', 8, 11), [
    'https://x.test/part08.rar',
    'https://x.test/part09.rar',
    'https://x.test/part10.rar',
    'https://x.test/part11.rar'
  ])
  assert.deepEqual(expandWildcard('https://x.test/img***.jpg', 1, 3), [
    'https://x.test/img001.jpg',
    'https://x.test/img002.jpg',
    'https://x.test/img003.jpg'
  ])
  assert.deepEqual(expandWildcard('https://x.test/img***.jpg', 99, 101), [
    'https://x.test/img099.jpg',
    'https://x.test/img100.jpg',
    'https://x.test/img101.jpg'
  ])
})

test('a number longer than its stars is not cut', () => {
  assert.equal(expandWildcard('https://x.test/a**', 123, 123)[0], 'https://x.test/a123')
})

test('a wildcard needs a *, a web link and a forward range', () => {
  assert.deepEqual(expandWildcard('https://x.test/none', 1, 3), [])
  assert.deepEqual(expandWildcard('https://x.test/*', 5, 1), [])
  assert.deepEqual(expandWildcard('ftp://x.test/*', 1, 2), [])
})
