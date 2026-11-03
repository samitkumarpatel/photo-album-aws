import test from 'node:test'
import assert from 'node:assert/strict'
import { sourcePoint, previewPoint } from '../src/ui/editor/imageGeometry.js'
import { normalizeEdit } from '../src/ui/editor/imageOps.js'
import { newLocalAdjustment, normalizeLocalAdjustments, applyMaskedAdjustment } from '../src/ui/editor/localAdjustments.js'
import { colorLook, applyPersonalPreset } from '../src/ui/editor/personalPresets.js'

test('source coordinates round trip through crop, every rotation, flips and straightening', () => {
  for (const quarter of [0, 1, 2, 3]) for (const flipX of [false, true]) for (const flipY of [false, true]) for (const angle of [-33, 0, 22]) {
    const edit = normalizeEdit({ quarter, flipX, flipY, angle, crop: { x: .15, y: .1, w: .65, h: .75 } })
    for (const [x, y] of [[.5, .5], [.4, .45], [.6, .55]]) {
      const projected = previewPoint(x, y, edit, 1800, 1200)
      const restored = sourcePoint(...projected, edit, 1800, 1200)
      assert.ok(Math.abs(restored[0] - x) < 1e-10); assert.ok(Math.abs(restored[1] - y) < 1e-10)
    }
  }
})

test('v1/v2 recipes gain empty local adjustments and v3 masks round trip without mutating input', () => {
  assert.deepEqual(normalizeEdit({ schemaVersion: 2 }).localAdjustments, [])
  const layer = newLocalAdjustment('brush', 'one', 'Face')
  layer.mask.strokes.push({ mode: 'paint', size: 10, softness: 60, opacity: 50, points: [[.2, .3], [.4, .5]] })
  layer.adjust.exposure = 50
  const restored = normalizeEdit(JSON.parse(JSON.stringify({ localAdjustments: [layer] })))
  assert.equal(restored.schemaVersion, 3); assert.deepEqual(restored.localAdjustments, [layer])
  restored.localAdjustments[0].mask.strokes[0].points[0][0] = .9
  assert.equal(layer.mask.strokes[0].points[0][0], .2)
})

test('mask normalization bounds values and rejects missing portrait data and overlong documents', () => {
  const layer = newLocalAdjustment('radial', 'one')
  layer.adjust.exposure = NaN; layer.strength = 200; layer.mask.start = [-1, 2]; layer.mask.feather = -1
  const [restored] = normalizeLocalAdjustments([layer])
  assert.equal(restored.adjust.exposure, 0); assert.equal(restored.strength, 100)
  assert.deepEqual(restored.mask.start, [0, 1]); assert.equal(restored.mask.feather, 0)
  assert.throws(() => normalizeLocalAdjustments([newLocalAdjustment('portrait', 'bad')]), /missing/)
  assert.throws(() => normalizeLocalAdjustments(new Array(13).fill(layer)), /12/)
  const portrait = newLocalAdjustment('portrait', 'person'); portrait.mask.data = 'data:image/png;base64,AAAA'
  assert.equal(normalizeLocalAdjustments([portrait])[0].mask.data, portrait.mask.data)
})

test('local exposure blends by selection alpha and strength while preserving image transparency', () => {
  const image = { data: new Uint8ClampedArray([80, 100, 120, 128, 80, 100, 120, 255, 80, 100, 120, 0]) }
  const layer = newLocalAdjustment('brush', 'one'); layer.adjust.exposure = 100; layer.strength = 50
  applyMaskedAdjustment(image, new Uint8Array([255, 0, 255]), layer)
  assert.deepEqual([...image.data], [120, 150, 180, 128, 80, 100, 120, 255, 80, 100, 120, 0])
  layer.visible = false
  const before = new Uint8ClampedArray(image.data)
  applyMaskedAdjustment(image, new Uint8Array([255, 255, 255]), layer)
  assert.deepEqual(image.data, before)
})

test('neutral local adjustments preserve exact bytes and warmth/saturation affect selected pixels only', () => {
  const image = { data: new Uint8ClampedArray([120, 90, 60, 255, 120, 90, 60, 255]) }
  const before = new Uint8ClampedArray(image.data), layer = newLocalAdjustment('brush', 'one')
  applyMaskedAdjustment(image, new Uint8Array([255, 255]), layer); assert.deepEqual(image.data, before)
  layer.adjust.warmth = 40; layer.adjust.saturation = -100
  applyMaskedAdjustment(image, new Uint8Array([255, 0]), layer)
  assert.equal(image.data[0], image.data[1]); assert.equal(image.data[1], image.data[2])
  assert.deepEqual(image.data.slice(4), before.slice(4))
})

test('color presets omit source selections and preserve the target photo selections', () => {
  const source = normalizeEdit({ localAdjustments: [newLocalAdjustment('brush', 'source')] })
  const target = normalizeEdit({ localAdjustments: [newLocalAdjustment('linear', 'target')] })
  const look = colorLook(source)
  assert.ok(!('localAdjustments' in look)); assert.equal(look.schemaVersion, 2)
  const applied = applyPersonalPreset(target, look)
  assert.equal(applied.schemaVersion, 3); assert.deepEqual(applied.localAdjustments, target.localAdjustments)
})
