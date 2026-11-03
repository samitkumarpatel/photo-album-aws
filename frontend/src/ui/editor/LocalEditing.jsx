import { useMemo, useRef, useState } from 'react'
import { newLocalAdjustment, DEFAULT_LOCAL_ADJUST, MAX_LOCAL_ADJUSTMENTS, MAX_MASK_STROKES, MAX_STROKE_POINTS } from './localAdjustments.js'
import { sourcePoint, previewPoint, orientedSize, coverScale } from './imageGeometry.js'

const clamp = (n, a, b) => Math.max(a, Math.min(b, n))
const roundedPoint = p => p.map(n => Math.round(n * 1e6) / 1e6)

export function useLocalEditing({ edit, commit, update, width, height, onError }) {
  const [selected, setSelected] = useState('')
  const [requestedMode, setMode] = useState('paint')
  const [size, setSize] = useState(10)
  const [softness, setSoftness] = useState(70)
  const [opacity, setOpacity] = useState(100)
  const [showMask, setShowMask] = useState(true)
  const [draft, setDraft] = useState(null)
  const [cursor, setCursor] = useState(null)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const gesture = useRef(null)
  const maskCanvas = useRef(null)
  const layers = edit.localAdjustments
  const active = layers.find(layer => layer.id === selected) || layers[0] || null
  const mode = requestedMode === 'shape' && !['linear', 'radial'].includes(active?.mask.type) ? 'paint' : requestedMode
  const layersForRender = useMemo(() => draft ? layers.map(layer => layer.id === draft.id ? draft : layer) : layers, [layers, draft])
  const displayed = draft || active
  const changeLayer = (patch, immediate = false) => {
    if (!active) return
    const next = { ...edit, localAdjustments: layers.map(layer => layer.id === active.id ? { ...layer, ...patch } : layer) }
    if (immediate) commit(next); else update({ localAdjustments: next.localAdjustments })
  }
  const cancelGesture = () => { const pending = !!gesture.current; gesture.current = null; setDraft(null); setCursor(null); return pending }
  function add(type, data = '') {
    if (layers.length >= MAX_LOCAL_ADJUSTMENTS) { onError('You can add up to 12 local adjustments to one photo.'); return }
    const label = { brush: 'Brush', linear: 'Linear gradient', radial: 'Radial gradient', portrait: 'Portrait' }[type]
    const layer = newLocalAdjustment(type, crypto.randomUUID(), label + ' ' + (layers.length + 1))
    if (type === 'portrait') layer.mask.data = data
    if (commit({ ...edit, localAdjustments: [...layers, layer] })) {
      setSelected(layer.id); setMode(type === 'linear' || type === 'radial' ? 'shape' : 'paint'); setShowMask(true)
    }
  }
  function duplicate() {
    if (!active || layers.length >= MAX_LOCAL_ADJUSTMENTS) { onError('You can add up to 12 local adjustments to one photo.'); return }
    const copy = structuredClone(active); copy.id = crypto.randomUUID(); copy.name = (active.name + ' copy').slice(0, 60)
    if (commit({ ...edit, localAdjustments: [...layers, copy] })) setSelected(copy.id)
  }
  function remove() {
    if (!active) return
    cancelGesture()
    commit({ ...edit, localAdjustments: layers.filter(layer => layer.id !== active.id) })
  }
  const source = (u, v) => roundedPoint(sourcePoint(u, v, edit, width, height))
  const atEvent = event => {
    const rect = event.currentTarget.getBoundingClientRect()
    return [clamp((event.clientX - rect.left) / rect.width, 0, 1), clamp((event.clientY - rect.top) / rect.height, 0, 1)]
  }
  function strokeAt(point) {
    const operation = active.mask.invert ? (mode === 'erase' ? 'paint' : 'erase') : mode
    return { mode: operation, size, softness, opacity, points: [point] }
  }
  function down(event) {
    if (event.button !== 0 || event.isPrimary === false || gesture.current || !active) return
    if (mode !== 'pan' && active.mask.strokes.length >= MAX_MASK_STROKES && mode !== 'shape') { onError('This selection has 120 strokes. Add another adjustment or clear its refinements.'); return }
    event.preventDefault(); event.currentTarget.focus({ preventScroll: true }); event.currentTarget.setPointerCapture(event.pointerId)
    const point = source(...atEvent(event))
    const stroke = mode === 'paint' || mode === 'erase' ? strokeAt(point) : null
    gesture.current = { pointer: event.pointerId, mode, layer: active, stroke, x: event.clientX, y: event.clientY, pan, point }
    if (mode !== 'pan') setDraft({ ...active, mask: { ...active.mask, ...(stroke ? { strokes: [...active.mask.strokes, stroke] } : { start: point, end: point }) } })
  }
  function move(event) {
    const uv = atEvent(event); setCursor(uv)
    const current = gesture.current
    if (!current || current.pointer !== event.pointerId) return
    if (current.mode === 'pan') { setPan({ x: current.pan.x + event.clientX - current.x, y: current.pan.y + event.clientY - current.y }); return }
    const point = source(...uv)
    if (current.stroke) {
      const last = current.stroke.points.at(-1)
      if (Math.hypot((point[0] - last[0]) * width, (point[1] - last[1]) * height) < Math.min(width, height) * .0005) return
      let points = [...current.stroke.points, point]
      if (points.length >= MAX_STROKE_POINTS) points = points.filter((_, i) => i % 2 === 0 || i === points.length - 1)
      current.stroke = { ...current.stroke, points }
      setDraft({ ...current.layer, mask: { ...current.layer.mask, strokes: [...current.layer.mask.strokes, current.stroke] } })
    } else setDraft({ ...current.layer, mask: { ...current.layer.mask, start: current.point, end: point } })
  }
  function up(event) {
    const current = gesture.current
    if (!current || current.pointer !== event.pointerId) return
    const canceled = event.type === 'pointercancel' || event.type === 'lostpointercapture'
    if (!canceled && current.mode !== 'pan') {
      const end = source(...atEvent(event))
      const mask = current.stroke ? { ...current.layer.mask, strokes: [...current.layer.mask.strokes, { ...current.stroke, points: [...current.stroke.points, end] }] }
        : Math.hypot(end[0] - current.point[0], end[1] - current.point[1]) > .001 ? { ...current.layer.mask, start: current.point, end } : current.layer.mask
      commit({ ...edit, localAdjustments: layers.map(layer => layer.id === current.layer.id ? { ...current.layer, mask } : layer) })
    }
    gesture.current = null; setDraft(null)
  }
  function key(event) {
    const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
    if (delta) {
      event.preventDefault(); event.stopPropagation()
      if (mode === 'pan') { setPan(previous => ({ x: previous.x + delta[0] * (event.shiftKey ? 50 : 10), y: previous.y + delta[1] * (event.shiftKey ? 50 : 10) })); return }
      const step = event.shiftKey ? .05 : .01
      setCursor(previous => [clamp((previous?.[0] ?? .5) + delta[0] * step, 0, 1), clamp((previous?.[1] ?? .5) + delta[1] * step, 0, 1)])
    } else if ((event.key === ' ' || event.key === 'Enter') && active && ['paint', 'erase'].includes(mode)) {
      event.preventDefault(); event.stopPropagation()
      if (active.mask.strokes.length >= MAX_MASK_STROKES) { onError('This selection has 120 strokes. Add another adjustment.'); return }
      changeLayer({ mask: { ...active.mask, strokes: [...active.mask.strokes, strokeAt(source(...(cursor || [.5, .5])))] } }, true)
    }
  }
  return { layers, active, displayed, selected, select: id => { cancelGesture(); setSelected(id) }, mode,
    setMode: value => { cancelGesture(); setMode(value) }, size, setSize, softness, setSoftness, opacity, setOpacity,
    showMask, setShowMask, maskCanvas, layersForRender, add, duplicate, remove, changeLayer, cancelGesture,
    zoom, pan, setZoom: value => { setZoom(value); setPan({ x: 0, y: 0 }) }, resetView: () => { setZoom(1); setPan({ x: 0, y: 0 }) },
    cursor, setCursor, width, height, edit, handlers: { onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: up, onLostPointerCapture: up, onPointerLeave: () => { if (!gesture.current) setCursor(null) }, onKeyDown: key },
  }
}

function Range({ label, value, min = 0, max = 100, step = 1, onChange }) {
  return <label className="ed-local-range"><span>{label}<output>{value}</output></span><input type="range" aria-label={label} value={value} min={min} max={max} step={step} onChange={event => onChange(Number(event.target.value))} /></label>
}

export function LocalAdjustmentControls({ local, disabled, portraitBusy, onPortrait, onCancelPortrait }) {
  const [type, setType] = useState('brush')
  const [section, setSection] = useState('mask')
  const { active } = local
  const setMask = patch => local.changeLayer({ mask: { ...active.mask, ...patch } })
  return <fieldset className="ed-local-controls" disabled={disabled}><legend className="visually-hidden">Selective editing</legend>
    <div className="ed-local-add"><label>New selection<select aria-label="New selection type" value={type} onChange={event => setType(event.target.value)}><option value="brush">Brush</option><option value="linear">Linear gradient</option><option value="radial">Radial gradient</option></select></label><button className="ed-ratio" disabled={local.layers.length >= MAX_LOCAL_ADJUSTMENTS} onClick={() => { local.add(type); setSection('mask') }}>Add selection</button></div>
    <div className="ed-local-actions"><button className="ed-ratio" disabled={portraitBusy || local.layers.length >= MAX_LOCAL_ADJUSTMENTS} onClick={() => { onPortrait(); setSection('mask') }}>{portraitBusy ? 'Selecting portrait…' : 'Select portrait'}</button>{portraitBusy && <button className="ed-text-button" onClick={onCancelPortrait}>Cancel selection</button>}</div>
    {active ? <>
      <label>Adjustment<select aria-label="Local adjustment" value={active.id} onChange={event => local.select(event.target.value)}>{local.layers.map(layer => <option key={layer.id} value={layer.id}>{layer.name || 'Untitled adjustment'}{layer.visible ? '' : ' (hidden)'}</option>)}</select></label>
      <div className="ed-local-actions"><label className="ed-local-check"><input type="checkbox" checked={active.visible} onChange={event => local.changeLayer({ visible: event.target.checked })} />Enabled</label><label className="ed-local-check"><input type="checkbox" checked={local.showMask} onChange={event => local.setShowMask(event.target.checked)} />Show selection</label></div>
      <label>Controls<select aria-label="Selective editing controls" value={section} onChange={event => setSection(event.target.value)}><option value="mask">Selection and brush</option><option value="adjust">Light and color</option><option value="manage">Name and manage</option></select></label>
      {section === 'adjust' && <>
        <Range label="Adjustment strength" value={active.strength} onChange={strength => local.changeLayer({ strength })} />
        {['exposure', 'warmth', 'saturation'].map(key => <Range key={key} label={'Local ' + key} value={active.adjust[key]} min={-100} onChange={value => local.changeLayer({ adjust: { ...active.adjust, [key]: value } })} />)}
        <button className="ed-text-button" onClick={() => local.changeLayer({ adjust: { ...DEFAULT_LOCAL_ADJUST }, strength: 100 }, true)}>Reset local adjustments</button>
      </>}
      {section === 'mask' && <>
        <label>Selection tool<select aria-label="Selection tool" value={local.mode} onChange={event => local.setMode(event.target.value)}><option value="paint">Paint selection</option><option value="erase">Erase selection</option>{['linear', 'radial'].includes(active.mask.type) && <option value="shape">Place gradient</option>}<option value="pan">Pan / view</option></select></label>
        <div className="ed-local-actions"><label>View scale<select aria-label="Selection view scale" value={local.zoom} onChange={event => local.setZoom(Number(event.target.value))}><option value="1">Fit</option><option value="2">2×</option><option value="4">4×</option></select></label><button className="ed-text-button" onClick={local.resetView}>Reset view</button></div>
        {['paint', 'erase'].includes(local.mode) && <>
          <Range label="Selection brush size" value={local.size} min={.2} max={40} step={.2} onChange={local.setSize} />
          <Range label="Selection brush softness" value={local.softness} onChange={local.setSoftness} />
          <Range label="Selection brush opacity" value={local.opacity} min={1} onChange={local.setOpacity} />
        </>}
        {['linear', 'radial'].includes(active.mask.type) && <>
          <Range label="Gradient feather" value={active.mask.feather} onChange={feather => setMask({ feather })} />
          <details><summary>Gradient position</summary>{['start', 'end'].flatMap(key => [0, 1].map(axis => <Range key={key + axis} label={`Gradient ${key} ${axis ? 'vertical' : 'horizontal'}`} value={Math.round(active.mask[key][axis] * 100)} onChange={value => setMask({ [key]: active.mask[key].map((old, i) => i === axis ? value / 100 : old) })} />))}</details>
        </>}
        <label className="ed-local-check"><input type="checkbox" checked={active.mask.invert} onChange={event => setMask({ invert: event.target.checked })} />Invert selection</label>
        <button className="ed-text-button" disabled={!active.mask.strokes.length} onClick={() => local.changeLayer({ mask: { ...active.mask, strokes: [] } }, true)}>Clear brush refinements</button>
        <p className="ed-hint">{local.mode === 'shape' ? 'Drag from the selected side toward the unselected side for a linear gradient, or from the center to the edge for a radial gradient. Position controls also support the keyboard.' : local.mode === 'pan' ? 'Drag to pan the enlarged photo, or focus the photo and use arrow keys.' : 'Paint on the photo. Use arrow keys to move the brush and Space or Enter to add a dab. Each stroke can be undone.'}</p>
      </>}
      {section === 'manage' && <>
        <label>Name<input aria-label="Local adjustment name" maxLength={60} value={active.name} onChange={event => local.changeLayer({ name: event.target.value })} /></label>
        <button className="ed-ratio" disabled={local.layers.length >= MAX_LOCAL_ADJUSTMENTS} onClick={local.duplicate}>Duplicate adjustment</button>
        <button className="ed-ratio" onClick={local.remove}>Delete adjustment</button>
      </>}
    </> : <p className="ed-hint">Add a selection, paint or place a gradient, then choose Light and color to adjust just that area. Portrait selection works best with people and can be refined with the brushes.</p>}
  </fieldset>
}

export function LocalSelectionOverlay({ local, display, canvasWidth, disabled }) {
  const layer = local.displayed
  if (!layer) return null
  const frame = orientedSize(local.width, local.height, local.edit.quarter)
  const diameter = Math.min(local.width, local.height) * local.size / 100 * coverScale(frame.w, frame.h, local.edit.angle) * display.w / Math.max(1, canvasWidth)
  const start = previewPoint(...layer.mask.start, local.edit, local.width, local.height)
  const end = previewPoint(...layer.mask.end, local.edit, local.width, local.height)
  return <div className={'ed-local-overlay' + (local.mode === 'pan' ? ' ed-local-pan' : '')} tabIndex={disabled ? -1 : 0} role="group" aria-label="Selective editing canvas" aria-describedby="local-canvas-help" {...(disabled ? {} : local.handlers)}>
    <canvas ref={local.maskCanvas} className="ed-local-mask" hidden={!local.showMask} aria-hidden="true" />
    {local.mode === 'shape' && <svg className="ed-local-guide" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><line x1={start[0] * 100} y1={start[1] * 100} x2={end[0] * 100} y2={end[1] * 100} /><circle cx={start[0] * 100} cy={start[1] * 100} r="1" /><circle cx={end[0] * 100} cy={end[1] * 100} r="1" /></svg>}
    {local.cursor && ['paint', 'erase'].includes(local.mode) && <span className="ed-local-cursor" style={{ left: local.cursor[0] * 100 + '%', top: local.cursor[1] * 100 + '%', width: diameter, height: diameter }} aria-hidden="true" />}
    <span id="local-canvas-help" className="visually-hidden">Paint or erase a selection by dragging. Arrow keys move the brush; Space or Enter adds a dab. Use the selection tool menu for gradients or panning.</span>
  </div>
}
