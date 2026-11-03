import test from 'node:test'
import assert from 'node:assert/strict'
import { CURVE_INPUTS, normalizeColor, toneTable, applyColorControls, histogram, mixColor } from '../src/ui/editor/colorControls.js'
import { DEFAULT_EDIT, combineParams, normalizeEdit, processPixels } from '../src/ui/editor/imageOps.js'
import { colorLook, applyPersonalPreset } from '../src/ui/editor/personalPresets.js'

const pixels = values => ({ width: values.length / 4, height: 1, data: new Uint8ClampedArray(values) })

test('neutral advanced controls keep old recipe output byte-for-byte, including alpha', () => {
  const input = [0, 10, 255, 0, 25, 60, 190, 128, 80, 80, 80, 255]
  const image = pixels(input)
  const oldRecipe = { adjust: { warmth: 20, brightness: 15 }, crop: { x: .1, y: .2, w: .8, h: .7 } }
  const edit = normalizeEdit(oldRecipe)
  const params = combineParams(edit, null)
  const legacy = { ...params }
  delete legacy.levels; delete legacy.curve; delete legacy.hsl
  assert.deepEqual(processPixels(pixels(input), legacy).data, processPixels(pixels(input), params).data)
  applyColorControls(image, edit)
  assert.deepEqual([...image.data], input)
  assert.deepEqual(edit.curve, CURVE_INPUTS)
  assert.deepEqual(oldRecipe, { adjust: { warmth: 20, brightness: 15 }, crop: { x: .1, y: .2, w: .8, h: .7 } })
})

test('Levels maps input endpoints and midtones, then Curves maps their output', () => {
  const table = toneTable({ levels: { black: 20, white: 220, gamma: 1 } })
  assert.equal(table[20], 0); assert.equal(table[220], 255); assert.equal(table[120], 128)
  assert.ok(toneTable({ levels: { gamma: 2 } })[64] > 64)
  const inverted = toneTable({ curve: [255, 191, 127, 63, 0] })
  for (let i = 0; i < 256; i++) assert.equal(inverted[i], 255 - i)
  const combined = toneTable({ levels: { black: 20, white: 220 }, curve: [255, 191, 127, 63, 0] })
  assert.equal(combined[20], 255); assert.equal(combined[220], 0)
})

test('malformed new recipe settings normalize into finite bounded controls without sharing state', () => {
  const edit = normalizeEdit({ schemaVersion: 1, levels: { black: 999, white: 0, gamma: NaN }, curve: [NaN, -10, 999], hsl: { red: { hue: Infinity, saturation: 200 } } })
  assert.deepEqual(edit.levels, { black: 254, white: 255, gamma: 1 })
  assert.deepEqual(edit.curve, [0, 0, 255, 192, 255])
  assert.equal(edit.hsl.red.saturation, 100); assert.equal(edit.schemaVersion, 3)
  edit.hsl.blue.hue = 40
  assert.equal(normalizeEdit({}).hsl.blue.hue, 0)
})

test('color mixer isolates ranges, feathers around red and preserves neutrals and alpha', () => {
  const settings = normalizeColor({ hsl: { red: { saturation: -100 } } })
  const image = pixels([255, 0, 0, 128, 0, 0, 255, 255, 100, 100, 100, 255, 255, 0, 0, 0])
  applyColorControls(image, settings)
  assert.deepEqual([...image.data], [128, 128, 128, 128, 0, 0, 255, 255, 100, 100, 100, 255, 255, 0, 0, 0])
  const nearRed = mixColor(255, 0, 1, settings.hsl)
  assert.ok(nearRed.every(channel => Math.abs(channel - 128) < 3))
  const shifted = pixels([255, 0, 0, 255])
  applyColorControls(shifted, { hsl: { red: { hue: 120 } } })
  assert.deepEqual([...shifted.data], [0, 255, 0, 255])
})

test('histogram ignores transparent pixels and reports channel clipping with alpha weighting', () => {
  const value = histogram(pixels([255, 255, 255, 0, 0, 0, 0, 255, 128, 128, 128, 255, 255, 20, 20, 255]))
  assert.equal(value.bins.reduce((sum, count) => sum + count, 0), 3)
  assert.equal(value.bins[0], 1); assert.equal(value.bins[128], 1)
  assert.ok(Math.abs(value.shadows - 100 / 3) < 1e-10)
  assert.ok(Math.abs(value.highlights - 100 / 3) < 1e-10)
  assert.deepEqual(histogram(pixels([1, 2, 3, 0])), { bins: new Array(256).fill(0), shadows: 0, highlights: 0 })
})

test('personal presets replace color settings only and replay identically after recipe serialization', () => {
  const source = normalizeEdit({ adjust: { contrast: 15 }, levels: { black: 10 }, curve: [0, 50, 140, 210, 255], hsl: { blue: { hue: 20 } }, text: { value: 'Source caption' }, crop: { x: .1, w: .5 }, background: { asset: 'private-data', maskData: 'private-mask' }, erasures: [[[0, 0], [1, 0], [1, 1], [0, 1]]] })
  const look = colorLook(source)
  assert.deepEqual(Object.keys(look).sort(), ['adjust', 'auto', 'curve', 'filter', 'hsl', 'levels', 'schemaVersion'])
  assert.ok(!JSON.stringify(look).includes('private'))
  const target = normalizeEdit({ text: { value: 'Target caption' }, crop: { y: .2 }, adjust: { exposure: 40 } })
  const applied = applyPersonalPreset(target, look)
  assert.deepEqual(applied.crop, target.crop); assert.deepEqual(applied.text, target.text)
  assert.equal(applied.adjust.exposure, 0); assert.equal(applied.adjust.contrast, 15)
  assert.deepEqual(applied.erasures, [])
  const restored = normalizeEdit(JSON.parse(JSON.stringify(applied)))
  const input = [20, 60, 240, 128, 64, 100, 128, 255]
  assert.deepEqual(processPixels(pixels(input), combineParams(restored, null)).data, processPixels(pixels(input), combineParams(source, null)).data)
  assert.deepEqual(DEFAULT_EDIT.curve, CURVE_INPUTS)
})
