import { withSourceTransform, orientedSize, coverScale, previewPoint } from './imageGeometry.js'

export const MAX_LOCAL_ADJUSTMENTS = 12
export const MAX_MASK_STROKES = 120
export const MAX_STROKE_POINTS = 2000
export const DEFAULT_LOCAL_ADJUST = Object.freeze({ exposure: 0, warmth: 0, saturation: 0 })
const clamp = (v, min, max) => Math.max(min, Math.min(max, v))
const bounded = (v, fallback, min, max) => typeof v === 'number' && Number.isFinite(v) ? clamp(v, min, max) : fallback
const point = (v, fallback) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite) ? v.map(n => Math.round(clamp(n, 0, 1) * 1e6) / 1e6) : [...fallback]

export function newLocalAdjustment(type, id, name = 'Adjustment') {
  return { id, name, visible: true, strength: 100, adjust: { ...DEFAULT_LOCAL_ADJUST }, mask: {
    type, start: [.35, .5], end: [.65, .5], feather: 75, invert: false, data: '', strokes: [],
  } }
}

export function normalizeLocalAdjustments(values) {
  if (!Array.isArray(values)) return []
  if (values.length > MAX_LOCAL_ADJUSTMENTS) throw new Error('This photo has more than 12 local adjustments.')
  const used = new Set()
  return values.filter(value => value && typeof value === 'object').map((value, i) => {
    let id = typeof value.id === 'string' ? value.id.slice(0, 80) : 'local-' + i
    while (used.has(id)) id += '-' + i
    used.add(id)
    const original = value.mask || {}, type = ['brush', 'linear', 'radial', 'portrait'].includes(original.type) ? original.type : 'brush'
    const base = newLocalAdjustment(type, id)
    const strokes = Array.isArray(original.strokes) ? original.strokes : []
    if (strokes.length > MAX_MASK_STROKES) throw new Error('A selection has more than 120 brush strokes.')
    const normalized = { ...base, name: typeof value.name === 'string' ? value.name.slice(0, 60) : base.name,
      visible: value.visible !== false, strength: bounded(value.strength, 100, 0, 100),
      adjust: Object.fromEntries(Object.keys(DEFAULT_LOCAL_ADJUST).map(key => [key, bounded(value.adjust?.[key], 0, -100, 100)])),
      mask: { ...base.mask, start: point(original.start, base.mask.start), end: point(original.end, base.mask.end),
        feather: bounded(original.feather, 75, 0, 100), invert: original.invert === true,
        data: typeof original.data === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(original.data) ? original.data : '',
        strokes: strokes.filter(stroke => stroke && Array.isArray(stroke.points) && stroke.points.length).map(stroke => {
          if (stroke.points.length > MAX_STROKE_POINTS) throw new Error('A brush stroke is too long. Use shorter strokes.')
          return { mode: stroke.mode === 'erase' ? 'erase' : 'paint', size: bounded(stroke.size, 6, .2, 40),
            softness: bounded(stroke.softness, 70, 0, 100), opacity: bounded(stroke.opacity, 100, 0, 100),
            points: stroke.points.filter(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)).map(p => point(p, [0, 0])) }
        }).filter(stroke => stroke.points.length),
      },
    }
    if (type === 'portrait' && !normalized.mask.data) throw new Error('A portrait selection is missing its saved mask.')
    return normalized
  })
}

/** A single opacity is applied after rasterizing a stroke, independent of pointer event density. */
function brushTile(stroke, width, height, radius) {
  const xs = stroke.points.map(p => p[0] * width), ys = stroke.points.map(p => p[1] * height)
  const x = Math.max(0, Math.floor(Math.min(...xs) - radius - 1)), y = Math.max(0, Math.floor(Math.min(...ys) - radius - 1))
  const right = Math.min(width, Math.ceil(Math.max(...xs) + radius + 1)), bottom = Math.min(height, Math.ceil(Math.max(...ys) + radius + 1))
  if (right <= x || bottom <= y) return null
  const tile = document.createElement('canvas'); tile.width = Math.max(1, right - x); tile.height = Math.max(1, bottom - y)
  const ctx = tile.getContext('2d')
  ctx.lineCap = ctx.lineJoin = 'round'; ctx.strokeStyle = ctx.fillStyle = '#fff'
  const steps = stroke.softness ? 16 : 1
  let previous = 0
  for (let step = 1; step <= steps; step++) {
    const target = step / steps
    ctx.globalAlpha = (target - previous) / (1 - previous)
    const r = radius * (1 - stroke.softness / 100 * (step - 1) / steps)
    if (stroke.points.length === 1) {
      ctx.beginPath(); ctx.arc(xs[0] - x, ys[0] - y, r, 0, Math.PI * 2); ctx.fill()
    } else {
      ctx.lineWidth = r * 2; ctx.beginPath(); ctx.moveTo(xs[0] - x, ys[0] - y)
      for (let i = 1; i < xs.length; i++) ctx.lineTo(xs[i] - x, ys[i] - y)
      ctx.stroke()
    }
    previous = target
  }
  return { tile, x, y }
}

export function renderAdjustmentMask(canvas, mask, width, height, edit, region, images = new Map()) {
  canvas.width = Math.max(1, Math.round(region.w)); canvas.height = Math.max(1, Math.round(region.h))
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  withSourceTransform(ctx, width, height, edit, region.x, region.y, () => {
    ctx.fillStyle = '#fff'
    const [sx, sy] = [mask.start[0] * width, mask.start[1] * height]
    const [ex, ey] = [mask.end[0] * width, mask.end[1] * height]
    if (mask.type === 'linear' || mask.type === 'radial') {
      const radius = Math.max(1, Math.hypot(ex - sx, ey - sy))
      const gradient = mask.type === 'linear' ? ctx.createLinearGradient(sx, sy, sx === ex && sy === ey ? sx + 1 : ex, ey) : ctx.createRadialGradient(sx, sy, 0, sx, sy, radius)
      if (mask.type === 'linear') {
        gradient.addColorStop(.5 - mask.feather / 200, '#fff'); gradient.addColorStop(.5 + mask.feather / 200, '#fff0')
      } else { gradient.addColorStop(1 - mask.feather / 100, '#fff'); gradient.addColorStop(1, '#fff0') }
      ctx.fillStyle = gradient; ctx.fillRect(0, 0, width, height)
    } else if (mask.type === 'portrait') {
      const image = images.get(mask.data)
      if (!image) throw new Error('The portrait selection is not ready. Reopen the editor to load it.')
      ctx.drawImage(image, 0, 0, width, height)
    }
  })
  // Rasterize brush tiles in output space. A small crop of a large source never
  // allocates a full-source mask, and stroke radii keep their source-relative size.
  const frame = orientedSize(width, height, edit.quarter)
  const outputEdit = { ...edit, crop: { x: region.x / frame.w, y: region.y / frame.h, w: region.w / frame.w, h: region.h / frame.h } }
  ctx.save()
  for (const stroke of mask.strokes) {
    const projected = { ...stroke, points: stroke.points.map(point => {
      const [x, y] = previewPoint(...point, outputEdit, width, height)
      return [x * region.w / canvas.width, y * region.h / canvas.height]
    }) }
    const radius = Math.min(width, height) * stroke.size / 200 * coverScale(frame.w, frame.h, edit.angle)
    const patch = brushTile(projected, canvas.width, canvas.height, radius)
    if (!patch) continue
    const { tile, x, y } = patch
    ctx.globalCompositeOperation = stroke.mode === 'erase' ? 'destination-out' : 'source-over'
    ctx.globalAlpha = stroke.opacity / 100; ctx.drawImage(tile, x, y)
    tile.width = tile.height = 1
  }
  ctx.restore()
  if (mask.invert) {
    ctx.globalCompositeOperation = 'source-out'; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.globalCompositeOperation = 'source-over'
  }
  return canvas
}

export function applyMaskedAdjustment(image, alpha, layer) {
  if (!layer.visible || !layer.strength || !Object.values(layer.adjust).some(Boolean)) return image
  const data = image.data, exposure = 2 ** (layer.adjust.exposure / 100), warmth = layer.adjust.warmth / 4, saturation = 1 + layer.adjust.saturation / 100
  for (let i = 0, pixel = 0; i < data.length; i += 4, pixel++) {
    const weight = alpha[pixel] / 255 * layer.strength / 100
    if (!weight || !data[i + 3]) continue
    let r = data[i] * exposure + warmth, g = data[i + 1] * exposure, b = data[i + 2] * exposure - warmth
    const luma = .2126 * r + .7152 * g + .0722 * b
    r = luma + (r - luma) * saturation; g = luma + (g - luma) * saturation; b = luma + (b - luma) * saturation
    data[i] += (clamp(r, 0, 255) - data[i]) * weight
    data[i + 1] += (clamp(g, 0, 255) - data[i + 1]) * weight
    data[i + 2] += (clamp(b, 0, 255) - data[i + 2]) * weight
  }
  return image
}

// Cache only preview alpha planes, bounded to 16 MB; history cannot retain raster canvases.
const cache = new Map()
let cachedBytes = 0
export function localMaskAlpha(mask, width, height, edit, region, images) {
  const key = [width, height, edit.quarter, edit.angle, edit.flipX, edit.flipY, region.x, region.y, region.w, region.h].join(',')
  const old = cache.get(mask)
  if (old?.key === key) return old.alpha
  const canvas = renderAdjustmentMask(document.createElement('canvas'), mask, width, height, edit, region, images)
  const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
  const alpha = Uint8Array.from({ length: canvas.width * canvas.height }, (_, i) => pixels[i * 4 + 3])
  canvas.width = canvas.height = 1
  if (alpha.length <= 1600 * 1600) {
    if (old) { cache.delete(mask); cachedBytes -= old.alpha.length }
    while (cachedBytes + alpha.length > 16_000_000 || cache.size >= 12) {
      const first = cache.keys().next().value; cachedBytes -= cache.get(first).alpha.length; cache.delete(first)
    }
    cache.set(mask, { key, alpha }); cachedBytes += alpha.length
  }
  return alpha
}
