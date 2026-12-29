import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { heicToJpeg, isDisplayP3, isHeic } from '../src/ui/editor/heic.js'
import { withMediaType } from '../src/ui/media.js'

const heic = await readFile(new URL('../../src/test/resources/media/rotated.heic', import.meta.url))

test('HEIC is recognised by content, not by name', () => {
  assert.equal(isHeic(heic), true)
  assert.equal(isHeic(new Uint8Array([0xff, 0xd8, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0])), false)
  assert.equal(isHeic(new Uint8Array(3)), false)
})

test('other formats are left alone without loading the decoder', async () => {
  assert.equal(await heicToJpeg(new Blob(['not an image at all'])), null)
})

test('the Display P3 profile name is found', () => {
  assert.equal(isDisplayP3(heic), false)
  const name = Buffer.from('Display P3', 'utf16le').swap16()
  assert.equal(isDisplayP3(Buffer.concat([heic.subarray(0, 40), name, heic.subarray(40)])), true)
})

test('the bundled decoder returns upright pixels', async () => {
  const { default: createLibheif } = await import('libheif-js/libheif-wasm/libheif-bundle.mjs')
  const libheif = createLibheif()
  const [image] = new libheif.HeifDecoder().decode(new Uint8Array(heic))
  const width = image.get_width(), height = image.get_height()
  assert.deepEqual([width, height], [480, 640])
  const data = await new Promise(resolve => image.display({ data: new Uint8ClampedArray(width * height * 4), width, height }, result => resolve(result.data)))
  assert.ok(data[2] > 150 && data[0] < 80, 'blue top left')
  assert.ok(data[(width - 5) * 4] > 150, 'red top right')
})

test('files without a type get one from the HEIC extension', () => {
  const file = withMediaType(new File(['x'], 'IMG_1.HEIC', { lastModified: 5 }))
  assert.deepEqual([file.type, file.name, file.lastModified, file.size], ['image/heic', 'IMG_1.HEIC', 5, 1])
  const text = new File(['x'], 'notes.txt'), jpeg = new File(['x'], 'odd.heic', { type: 'image/jpeg' })
  assert.equal(withMediaType(text), text)
  assert.equal(withMediaType(jpeg), jpeg)
})
