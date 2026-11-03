import { ADJUSTMENTS, normalizeEdit } from './imageOps.js'

export function colorLook(edit) {
  const normalized = normalizeEdit(edit)
  return {
    schemaVersion: 2,
    adjust: Object.fromEntries(ADJUSTMENTS.map(({ key, min, max }) => [key, Math.max(min, Math.min(max, Number(normalized.adjust[key]) || 0))])),
    filter: { ...normalized.filter }, auto: { ...normalized.auto },
    levels: normalized.levels, curve: normalized.curve, hsl: normalized.hsl,
  }
}

// Presets replace the look; geometry, selections, captions and assets remain photo-specific.
export function applyPersonalPreset(edit, look) {
  return { ...edit, ...colorLook(look), schemaVersion: 3 }
}
