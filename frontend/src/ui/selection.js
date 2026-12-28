export const MAX_SELECTED = 100

/** Adds everything between the last chosen item and `id`, in display order. Without a visible start, adds just `id`. */
export function selectRange(selected, orderedIds, anchor, id) {
  const next = new Set(selected)
  const end = orderedIds.indexOf(id)
  const start = orderedIds.indexOf(anchor)
  const range = start < 0 || end < 0 ? [id] : start <= end ? orderedIds.slice(start, end + 1) : orderedIds.slice(end, start + 1).reverse()
  for (const item of range) if (next.size < MAX_SELECTED) next.add(item)
  return next
}
