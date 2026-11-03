export const orientedSize = (width, height, quarter) => quarter % 2 ? { w: height, h: width } : { w: width, h: height }

export function coverScale(w, h, angle) {
  const t = Math.abs(angle * Math.PI / 180), c = Math.cos(t), s = Math.sin(t)
  return Math.max((w * c + h * s) / w, (w * s + h * c) / h)
}

/** Inverse of the canvas transform, retaining source coordinates for every selection. */
export function sourcePoint(u, v, edit, width, height) {
  const frame = orientedSize(width, height, edit.quarter)
  let x = (edit.crop.x + u * edit.crop.w) * frame.w - frame.w / 2
  let y = (edit.crop.y + v * edit.crop.h) * frame.h - frame.h / 2
  const angle = -edit.angle * Math.PI / 180
  ;[x, y] = [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle)]
  x *= edit.flipX ? -1 : 1; y *= edit.flipY ? -1 : 1
  const quarter = -edit.quarter * Math.PI / 2
  ;[x, y] = [x * Math.cos(quarter) - y * Math.sin(quarter), x * Math.sin(quarter) + y * Math.cos(quarter)]
  const scale = coverScale(frame.w, frame.h, edit.angle)
  return [Math.max(0, Math.min(1, x / scale / width + .5)), Math.max(0, Math.min(1, y / scale / height + .5))]
}

/** Project a source point into the cropped preview. Deliberately retains offscreen positions. */
export function previewPoint(u, v, edit, width, height) {
  const frame = orientedSize(width, height, edit.quarter), scale = coverScale(frame.w, frame.h, edit.angle)
  let x = (u - .5) * width * scale, y = (v - .5) * height * scale
  const quarter = edit.quarter * Math.PI / 2
  ;[x, y] = [x * Math.cos(quarter) - y * Math.sin(quarter), x * Math.sin(quarter) + y * Math.cos(quarter)]
  x *= edit.flipX ? -1 : 1; y *= edit.flipY ? -1 : 1
  const angle = edit.angle * Math.PI / 180
  ;[x, y] = [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle)]
  return [((x + frame.w / 2) / frame.w - edit.crop.x) / edit.crop.w, ((y + frame.h / 2) / frame.h - edit.crop.y) / edit.crop.h]
}

export function withSourceTransform(ctx, width, height, edit, offsetX, offsetY, draw) {
  const { w, h } = orientedSize(width, height, edit.quarter)
  ctx.save()
  ctx.translate(w / 2 - offsetX, h / 2 - offsetY)
  ctx.rotate(edit.angle * Math.PI / 180)
  ctx.scale(edit.flipX ? -1 : 1, edit.flipY ? -1 : 1)
  ctx.rotate(edit.quarter * Math.PI / 2)
  const scale = coverScale(w, h, edit.angle)
  ctx.scale(scale, scale)
  ctx.translate(-width / 2, -height / 2)
  draw(ctx)
  ctx.restore()
}
