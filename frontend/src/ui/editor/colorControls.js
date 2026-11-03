// Shared by preview, export and batch editing. All operations preserve alpha.
export const COLOR_RANGES = [
  ['red', 'Reds', 0], ['orange', 'Oranges', 30], ['yellow', 'Yellows', 60],
  ['green', 'Greens', 120], ['aqua', 'Aquas', 180], ['blue', 'Blues', 240],
  ['purple', 'Purples', 270], ['magenta', 'Magentas', 300],
]
export const CURVE_INPUTS = [0, 64, 128, 192, 255]
export const DEFAULT_COLOR = Object.freeze({
  levels: Object.freeze({ black: 0, white: 255, gamma: 1 }),
  curve: Object.freeze([...CURVE_INPUTS]),
  hsl: Object.freeze(Object.fromEntries(COLOR_RANGES.map(([id]) => [id, Object.freeze({ hue: 0, saturation: 0, lightness: 0 })]))),
})
const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
const number = (value, fallback, min, max) => typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : fallback

export function normalizeColor(value = {}) {
  const black = Math.round(number(value?.levels?.black, 0, 0, 254))
  return {
    levels: { black, white: Math.round(number(value?.levels?.white, 255, black + 1, 255)), gamma: number(value?.levels?.gamma, 1, .1, 3) },
    curve: CURVE_INPUTS.map((x, i) => Math.round(number(value?.curve?.[i], x, 0, 255))),
    hsl: Object.fromEntries(COLOR_RANGES.map(([id]) => [id, {
      hue: number(value?.hsl?.[id]?.hue, 0, -180, 180),
      saturation: number(value?.hsl?.[id]?.saturation, 0, -100, 100),
      lightness: number(value?.hsl?.[id]?.lightness, 0, -100, 100),
    }])),
  }
}

export function hasColorChanges(value) {
  const { levels, curve, hsl } = normalizeColor(value)
  return levels.black !== 0 || levels.white !== 255 || levels.gamma !== 1
    || curve.some((y, i) => y !== CURVE_INPUTS[i])
    || Object.values(hsl).some(range => range.hue || range.saturation || range.lightness)
}

export function toneTable(value) {
  const { levels, curve } = normalizeColor(value)
  return Uint8ClampedArray.from({ length: 256 }, (_, input) => {
    const leveled = 255 * clamp((input - levels.black) / (levels.white - levels.black), 0, 1) ** (1 / levels.gamma)
    const right = CURVE_INPUTS.findIndex(x => x >= leveled)
    if (right <= 0) return curve[0]
    const left = right - 1
    return curve[left] + (curve[right] - curve[left]) * (leveled - CURVE_INPUTS[left]) / (CURVE_INPUTS[right] - CURVE_INPUTS[left])
  })
}

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min
  const lightness = (max + min) / 2
  if (!delta) return [0, 0, lightness]
  let hue = max === r ? (g - b) / delta : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4
  hue = (hue * 60 + 360) % 360
  return [hue, delta / (1 - Math.abs(2 * lightness - 1)), lightness]
}

function hslToRgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2
  const channels = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x]
  return channels.map(channel => (channel + m) * 255)
}

// Interpolation between adjacent hue centers feathers ranges and wraps across red.
export function mixColor(r, g, b, hsl) {
  let [h, s, l] = rgbToHsl(r, g, b)
  if (!s) return [r, g, b]
  let left = COLOR_RANGES.length - 1
  for (let i = 0; i < COLOR_RANGES.length - 1; i++) if (h >= COLOR_RANGES[i][2] && h < COLOR_RANGES[i + 1][2]) { left = i; break }
  const right = (left + 1) % COLOR_RANGES.length
  const t = (h - COLOR_RANGES[left][2]) / ((right ? COLOR_RANGES[right][2] : 360) - COLOR_RANGES[left][2])
  const a = hsl[COLOR_RANGES[left][0]], z = hsl[COLOR_RANGES[right][0]]
  const delta = key => a[key] * (1 - t) + z[key] * t
  // Low-chroma pixels fade out of the selection instead of acquiring a color cast.
  const weight = Math.min(1, s * 4)
  h = (h + delta('hue') * weight + 360) % 360
  const saturation = delta('saturation') / 100 * weight
  s = clamp(saturation < 0 ? s * (1 + saturation) : s + (1 - s) * saturation, 0, 1)
  const lightness = delta('lightness') / 100 * weight
  l = clamp(lightness < 0 ? l * (1 + lightness) : l + (1 - l) * lightness, 0, 1)
  return hslToRgb(h, s, l)
}

export function applyColorControls(image, value) {
  if (!hasColorChanges(value)) return image
  const normalized = normalizeColor(value), table = toneTable(normalized)
  const mixing = Object.values(normalized.hsl).some(range => range.hue || range.saturation || range.lightness)
  const d = image.data
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue
    if (mixing) {
      const rgb = mixColor(table[d[i]], table[d[i + 1]], table[d[i + 2]], normalized.hsl)
      d[i] = rgb[0]; d[i + 1] = rgb[1]; d[i + 2] = rgb[2]
    } else {
      d[i] = table[d[i]]; d[i + 1] = table[d[i + 1]]; d[i + 2] = table[d[i + 2]]
    }
  }
  return image
}

export function histogram(image) {
  const bins = new Array(256).fill(0)
  let pixels = 0, shadows = 0, highlights = 0
  for (let i = 0; i < image.data.length; i += 4) {
    const [r, g, b, alpha] = image.data.subarray(i, i + 4)
    if (!alpha) continue
    const weight = alpha / 255
    bins[Math.round(.2126 * r + .7152 * g + .0722 * b)] += weight
    pixels += weight
    if (r === 0 || g === 0 || b === 0) shadows += weight
    if (r === 255 || g === 255 || b === 255) highlights += weight
  }
  return { bins, shadows: pixels ? shadows / pixels * 100 : 0, highlights: pixels ? highlights / pixels * 100 : 0 }
}
