import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Aperture, Check, CircleDot, CloudFog, Contrast, Copy, Crop, Droplet, Droplets, Eye, FlipHorizontal2, FlipVertical2,
  Moon, Pipette, Redo2, RotateCcw, Save, SlidersHorizontal, Sparkles, Sun, Sunrise, Thermometer, Triangle,
  Undo2, WandSparkles, X, Blend, Focus, Waves, Film, Type, Scissors, Eraser, Columns2,
} from 'lucide-react'
import { ADJUSTMENTS, ASPECTS, DEFAULT_EDIT, FILTERS, analyze, combineParams, exportBlob, orientedSize, outputFormat, render, sameEdit, scaledCopy, normalizeEdit, sourcePoint, paintedMask } from './imageOps.js'
import CameraSpinner from '../CameraSpinner.jsx'
import { api } from '../api.js'
import { mediaUrl } from '../media.js'
import OverflowTools from './OverflowTools.jsx'
import { loadEditableImage } from './loadImage.js'
import { saveEditedPhoto } from './savePhoto.js'
import { drawnCrop } from './cropSelection.js'
import { hasColorChanges, histogram } from './colorControls.js'
import ColorControls, { Histogram } from './ColorControls.jsx'
import PersonalPresets from './PersonalPresets.jsx'
import { loadLocalMaskImages } from './editDocument.js'
import { renderAdjustmentMask } from './localAdjustments.js'
import { useLocalEditing, LocalAdjustmentControls, LocalSelectionOverlay } from './LocalEditing.jsx'
import './editor.css'

const ICONS = {
  exposure: Aperture, brightness: Sun, contrast: Contrast, highlights: Sunrise, shadows: Moon, saturation: Droplet,
  vibrance: Droplets, warmth: Thermometer, tint: Pipette, fade: CloudFog, sharpen: Triangle, vignette: CircleDot,
  clarity: Focus, denoise: Waves, grain: Film, blur: CloudFog,
}
const TABS = [['auto', 'Auto', WandSparkles], ['adjust', 'Adjust', SlidersHorizontal], ['filters', 'Filters', Blend], ['crop', 'Crop', Crop], ['eraser', 'Eraser', Eraser], ['text', 'Text', Type], ['background', 'Background', Scissors], ['watermark', 'Watermark', Copy]]
const PREVIEW_SIDE = 1600
const clamp = (v, min, max) => Math.min(max, Math.max(min, v))

function preparePhoto(image) {
  const preview = scaledCopy(image, PREVIEW_SIDE)
  const autoParams = analyze(image)
  const tiny = scaledCopy(image, 160)
  const thumbs = {}
  for (const filter of FILTERS) {
    const c = render(document.createElement('canvas'), tiny, tiny.width, tiny.height, DEFAULT_EDIT, combineParams({ ...DEFAULT_EDIT, filter: { id: filter.id, strength: 100 } }, null))
    thumbs[filter.id] = c.toDataURL('image/jpeg', 0.8)
  }
  return { image, preview, autoParams, thumbs }
}

/* ---------- crop math (all values are fractions of the frame) ---------- */

function fitAspect(ratio) {
  if (!ratio) return { x: 0, y: 0, w: 1, h: 1 }
  let w = 1, h = 1 / ratio
  if (h > 1) { h = 1; w = ratio }
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h }
}

function resizeCrop(c0, handle, dx, dy, ratio) {
  const MIN = 0.06
  if (handle === 'move') return { ...c0, x: clamp(c0.x + dx, 0, 1 - c0.w), y: clamp(c0.y + dy, 0, 1 - c0.h) }
  let l = c0.x, t = c0.y, r = c0.x + c0.w, b = c0.y + c0.h
  if (handle.includes('w')) l = clamp(l + dx, 0, r - MIN)
  if (handle.includes('e')) r = clamp(r + dx, l + MIN, 1)
  if (handle.includes('n')) t = clamp(t + dy, 0, b - MIN)
  if (handle.includes('s')) b = clamp(b + dy, t + MIN, 1)
  if (!ratio) return { x: l, y: t, w: r - l, h: b - t }
  const ax = handle.includes('w') ? r : handle.includes('e') ? l : c0.x + c0.w / 2
  const ay = handle.includes('n') ? b : handle.includes('s') ? t : c0.y + c0.h / 2
  let w = r - l, h = b - t
  if (handle === 'n' || handle === 's') w = h * ratio
  else if (handle === 'e' || handle === 'w') h = w / ratio
  else if (w / h > ratio) h = w / ratio
  else w = h * ratio
  const maxW = handle.includes('w') ? ax : handle.includes('e') ? 1 - ax : 2 * Math.min(ax, 1 - ax)
  const maxH = handle.includes('n') ? ay : handle.includes('s') ? 1 - ay : 2 * Math.min(ay, 1 - ay)
  if (w > maxW) { w = maxW; h = w / ratio }
  if (h > maxH) { h = maxH; w = h * ratio }
  const x = handle.includes('w') ? ax - w : handle.includes('e') ? ax : ax - w / 2
  const y = handle.includes('n') ? ay - h : handle.includes('s') ? ay : ay - h / 2
  return { x, y, w, h }
}

/* ---------- small UI pieces ---------- */

function Slider({ label, value, min, max, onChange, format = v => (v > 0 ? '+' : '') + v, onReset }) {
  const zero = min < 0 ? (0 - min) / (max - min) * 100 : 0
  const pos = (value - min) / (max - min) * 100
  const from = Math.min(zero, pos), to = Math.max(zero, pos)
  return <div className="ed-slider">
    <div className="ed-slider-head">
      <span>{label}</span>
      <output>{format(value)}</output>
      {onReset && <button className="ed-text-button" onClick={onReset} disabled={value === 0}>Reset</button>}
    </div>
    <input type="range" min={min} max={max} value={value} aria-label={label} onChange={e => onChange(Number(e.target.value))}
      onDoubleClick={onReset}
      style={{ '--from': from + '%', '--to': to + '%', '--zero': zero + '%' }} className={min < 0 ? 'bipolar' : ''} />
  </div>
}

// A setting picker keeps every property reachable without a scrolling panel.
function SettingPicker({ options, label = 'Setting' }) {
  const [selected, setSelected] = useState(options[0].id)
  const active = options.find(option => option.id === selected) || options[0]
  return <div className="ed-setting-picker">
    <label className="ed-setting-label">{label}<select aria-label={label} value={active.id} onChange={event => setSelected(event.target.value)}>{options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
    <div className="ed-setting-value">{active.control}</div>
  </div>
}

/* ---------- editor ---------- */

export default function PhotoEditor({ item, src, onClose, onSaved }) {
  const dialog = useRef(null)
  const stage = useRef(null)
  const canvas = useRef(null)
  const beforeCanvas = useRef(null)
  const full = useRef(null)      // full-resolution HTMLImageElement
  const preview = useRef(null)   // downscaled canvas for fast previews
  const drag = useRef(null)
  const [status, setStatus] = useState('loading')
  const [error, setError] = useState('')
  const [edit, setEdit] = useState(DEFAULT_EDIT)
  const [savedEdit, setSavedEdit] = useState(DEFAULT_EDIT)
  const baseVersion = useRef(item.version || 1)
  const [history, setHistory] = useState({ stack: [DEFAULT_EDIT], index: 0 })
  const [tab, setTab] = useState('adjust')
  const [drawingCrop, setDrawingCrop] = useState(false)
  const [active, setActive] = useState('brightness')
  const [adjustTool, setAdjustTool] = useState('basic')
  const [showHistogram, setShowHistogram] = useState(false)
  const [histogramValue, setHistogramValue] = useState(null)
  const [split, setSplit] = useState(false)
  const [splitPosition, setSplitPosition] = useState(50)
  const [autoParams, setAutoParams] = useState(null)
  const [thumbs, setThumbs] = useState({})
  const [comparing, setComparing] = useState(false)
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 })
  const [display, setDisplay] = useState({ w: 0, h: 0 })
  const [saveMenu, setSaveMenu] = useState(false)
  const [saving, setSaving] = useState(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const backgroundWorker = useRef(null)
  const [backgroundMask, setBackgroundMask] = useState(null)
  const [backgroundBusy, setBackgroundBusy] = useState(false)
  const [backgroundProgress, setBackgroundProgress] = useState('')
  const [backgroundImage, setBackgroundImage] = useState(null)
  const [backgroundImageBusy, setBackgroundImageBusy] = useState(false)
  const [brushMode, setBrushMode] = useState('off')
  const [brushSize, setBrushSize] = useState(6)
  const strokeDrag = useRef(null)
  const eraseDrag = useRef(null)
  const [eraseSelection, setEraseSelection] = useState(null)
  const [localMaskImages, setLocalMaskImages] = useState(() => new Map())
  const portraitSelection = useRef(null)

  const update = patch => setEdit(e => ({ ...e, ...(typeof patch === 'function' ? patch(e) : patch) }))
  function commitEdit(next) {
    if (new TextEncoder().encode(JSON.stringify(next)).length > 1_800_000) {
      setError('This edit is getting too large. Remove an adjustment or some brush refinements before adding more.'); return false
    }
    if (sameEdit(next, edit)) return true
    setHistory(previous => {
      let stack = previous.stack.slice(0, previous.index + 1)
      if (!sameEdit(stack.at(-1), edit)) stack.push(edit)
      stack = [...stack, next].slice(-60)
      return { stack, index: stack.length - 1 }
    })
    setEdit(next); return true
  }
  const local = useLocalEditing({ edit, commit: commitEdit, update, width: full.current?.naturalWidth || 1, height: full.current?.naturalHeight || 1, onError: setError })
  portraitSelection.current = mask => {
    const snapshot = scaledCopy(paintedMask(mask, edit.background.strokes), 1024)
    const data = snapshot.toDataURL('image/png')
    setLocalMaskImages(previous => new Map(previous).set(data, snapshot))
    local.add('portrait', data)
  }
  const renderedEdit = useMemo(() => ({ ...edit, localAdjustments: local.layersForRender }), [edit, local.layersForRender])

  useEffect(() => {
    const retained = new Set([...history.stack, edit].flatMap(document => document.localAdjustments.map(layer => layer.mask.data).filter(Boolean)))
    if ([...localMaskImages.keys()].some(data => !retained.has(data))) setLocalMaskImages(previous => new Map([...previous].filter(([data]) => retained.has(data))))
  }, [history, edit, localMaskImages])

  useEffect(() => () => { backgroundWorker.current?.terminate(); backgroundWorker.current = null }, [])

  const params = useMemo(() => combineParams(edit, autoParams), [edit, autoParams])
  const dirty = !sameEdit(edit, savedEdit)
  const cropping = tab === 'crop'
  const selecting = tab === 'adjust' && adjustTool === 'local'
  const splitAllowed = !cropping && !selecting && !['eraser', 'background'].includes(tab)
  const showSplit = split && splitAllowed && !comparing

  /* open as a modal and load the image */
  useEffect(() => {
    const previous = document.activeElement
    const node = dialog.current
    const overflow = document.documentElement.style.overflow
    document.documentElement.style.overflow = 'hidden'
    node.showModal()
    node.focus()
    return () => { node.close(); document.documentElement.style.overflow = overflow; if (previous?.isConnected) previous.focus() }
  }, [])

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    ;(async () => {
      let editDocument = null
      try { editDocument = await api('/api/albums/' + item.albumId + '/photos/' + item.id + '/edit', { signal: controller.signal }) }
      catch (e) { if (e.status !== 404) throw e }
      const recipe = normalizeEdit(editDocument?.recipe || {})
      let photo, reduced = false
      try { photo = preparePhoto(await loadEditableImage(editDocument?.url || src, controller.signal)) }
      catch (e) {
        if (controller.signal.aborted) throw e
        // Phones can decode an original but still fail while drawing or reading its
        // pixels. Include preview preparation in the fallback, not only loading.
        console.warn('Full-size photo could not be opened for editing; using the display copy.', e)
        photo = preparePhoto(await loadEditableImage(mediaUrl(item, 'display'), controller.signal))
        reduced = true
      }
      let mask = null
      if (editDocument?.recipe?.background?.maskData) {
        const maskImage = await loadEditableImage(editDocument.recipe.background.maskData, controller.signal)
        mask = scaledCopy(maskImage, 1024)
      }
      const localImages = await loadLocalMaskImages(recipe, controller.signal)
      if (cancelled) return
      baseVersion.current = editDocument?.baseVersion || item.version || 1
      setEdit(recipe); setSavedEdit(recipe); setHistory({ stack: [recipe], index: 0 }); setBackgroundMask(mask)
      setLocalMaskImages(localImages)
      full.current = photo.image
      preview.current = photo.preview
      setAutoParams(photo.autoParams)
      setThumbs(photo.thumbs)
      setStatus('ready')
      if (reduced) setError('This device couldn’t open the full-size photo, so you’re editing a smaller copy (up to 2048 px).')
    })().catch(e => { if (!cancelled) { console.error('Photo editor failed to open the photo', e); setStatus('error'); setError('This photo couldn’t be opened for editing. Check your connection, or the format may not be supported in the browser.') } })
    return () => { cancelled = true; controller.abort() }
  }, [src, item.albumId, item.id])

  useEffect(() => {
    let cancelled = false
    setBackgroundImage(null)
    if (!edit.background.asset) { setBackgroundImageBusy(false); return }
    setBackgroundImageBusy(true)
    loadEditableImage(edit.background.asset).then(image => {
      if (!cancelled) { setBackgroundImage(image); setBackgroundImageBusy(false) }
    }).catch(() => { if (!cancelled) { setError('The replacement background couldn’t be opened. Choose another image.'); setBackgroundImageBusy(false) } })
    return () => { cancelled = true }
  }, [edit.background.asset])

  // Follow the visible viewport when a phone keyboard opens, keeping the preview above the tools.
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const updateViewport = () => {
      dialog.current?.style.setProperty('--ed-viewport-height', Math.min(window.innerHeight, viewport.height) + 'px')
    }
    updateViewport()
    viewport.addEventListener('resize', updateViewport)
    return () => viewport.removeEventListener('resize', updateViewport)
  }, [])

  /* keep track of the space available for the preview */
  useEffect(() => {
    const node = stage.current
    if (!node) return
    const observer = new ResizeObserver(([entry]) => setStageSize({ w: entry.contentRect.width, h: entry.contentRect.height }))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  /* render the preview (throttled to animation frames) */
  useEffect(() => {
    if (status !== 'ready' || !canvas.current) return
    const frame = requestAnimationFrame(() => {
      const p = preview.current
      if (comparing) render(canvas.current, p, p.width, p.height, DEFAULT_EDIT, null, 'final')
      else render(canvas.current, p, p.width, p.height, renderedEdit, params, cropping ? 'full' : 'final', backgroundMask, backgroundImage, localMaskImages)
      if (selecting && !comparing && local.showMask && local.displayed && local.maskCanvas.current) {
        const f = orientedSize(p.width, p.height, edit.quarter)
        const region = { x: edit.crop.x * f.w, y: edit.crop.y * f.h, w: edit.crop.w * f.w, h: edit.crop.h * f.h }
        const overlay = renderAdjustmentMask(local.maskCanvas.current, local.displayed.mask, p.width, p.height, edit, region, localMaskImages)
        const context = overlay.getContext('2d'); context.globalCompositeOperation = 'source-in'; context.fillStyle = '#ff425b77'; context.fillRect(0, 0, overlay.width, overlay.height); context.globalCompositeOperation = 'source-over'
      }
      if (showSplit && beforeCanvas.current) {
        const geometry = { ...DEFAULT_EDIT, crop: edit.crop, quarter: edit.quarter, angle: edit.angle, flipX: edit.flipX, flipY: edit.flipY }
        render(beforeCanvas.current, p, p.width, p.height, geometry, null)
      }
      if (showHistogram) {
        const sample = scaledCopy(canvas.current, 256)
        setHistogramValue(histogram(sample.getContext('2d').getImageData(0, 0, sample.width, sample.height)))
      }
      const cw = canvas.current.width, ch = canvas.current.height
      const scale = Math.min(stageSize.w / cw, stageSize.h / ch, 1.5)
      const next = { w: Math.floor(cw * scale), h: Math.floor(ch * scale) }
      setDisplay(prev => prev.w === next.w && prev.h === next.h ? prev : next)
    })
    return () => cancelAnimationFrame(frame)
  }, [status, edit, renderedEdit, params, cropping, comparing, stageSize, backgroundMask, backgroundImage, localMaskImages, showSplit, showHistogram, selecting, local.showMask, local.displayed?.mask])

  /* history: commit a snapshot shortly after changes settle */
  useEffect(() => {
    const timer = setTimeout(() => setHistory(h => {
      if (sameEdit(h.stack[h.index], edit)) return h
      const stack = [...h.stack.slice(0, h.index + 1), edit].slice(-60)
      return { stack, index: stack.length - 1 }
    }), 350)
    return () => clearTimeout(timer)
  }, [edit])
  const canUndo = history.index > 0 || !sameEdit(history.stack[history.index], edit)
  const canRedo = history.index < history.stack.length - 1
  const undo = useCallback(() => {
    setHistory(h => {
      const pending = !sameEdit(h.stack[h.index], edit)
      const index = pending ? h.index : Math.max(0, h.index - 1)
      setEdit(h.stack[index])
      return { stack: pending ? [...h.stack.slice(0, h.index + 1), edit] : h.stack, index }
    })
  }, [edit])
  const redo = useCallback(() => {
    setHistory(h => { if (h.index >= h.stack.length - 1) return h; setEdit(h.stack[h.index + 1]); return { ...h, index: h.index + 1 } })
  }, [])

  /* helpers that change the edit */
  const setAdjust = (key, value) => update(e => ({ adjust: { ...e.adjust, [key]: value } }))
  const setText = patch => update(e => ({ text: { ...e.text, ...patch } }))
  const setBackground = patch => update(e => ({ background: { ...e.background, ...patch } }))
  function cancelBackground() {
    backgroundWorker.current?.terminate()
    backgroundWorker.current = null
    setBackgroundBusy(false)
    setBackgroundProgress('')
  }
  function removeBackground(target = 'background') {
    if (status !== 'ready' || backgroundBusy || saving) return
    if (backgroundMask) { if (target === 'local') portraitSelection.current(backgroundMask); else setBackground({ on: true }); return }
    setSaveMenu(false); setError(''); setBackgroundBusy(true); setBackgroundProgress('Preparing photo…')
    try {
      const sample = scaledCopy(full.current, 1024)
      const pixels = sample.getContext('2d').getImageData(0, 0, sample.width, sample.height).data
      const worker = new Worker(new URL('./background.worker.js', import.meta.url), { type: 'module' })
      backgroundWorker.current = worker
      worker.onmessage = ({ data }) => {
        if (backgroundWorker.current !== worker) return
        if (data.status === 'done') {
          const mask = document.createElement('canvas')
          mask.width = data.width; mask.height = data.height
          mask.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data.pixels), data.width, data.height), 0, 0)
          setBackgroundMask(mask)
          if (target === 'local') portraitSelection.current(mask)
          else setBackground({ on: true })
          cancelBackground()
        } else if (data.status === 'error') {
          setError(data.message)
          cancelBackground()
        } else setBackgroundProgress(data.message)
      }
      worker.onerror = () => {
        if (backgroundWorker.current !== worker) return
        setError('The background tool couldn’t start. Check your connection and try again with a recent browser.')
        cancelBackground()
      }
      worker.postMessage({ pixels: pixels.buffer, width: sample.width, height: sample.height }, [pixels.buffer])
    } catch {
      setError('The background tool couldn’t start. Try again with a recent browser.')
      cancelBackground()
    }
  }
  const frame = preview.current ? orientedSize(preview.current.width, preview.current.height, edit.quarter) : { w: 1, h: 1 }
  const ratioFor = (aspectId, f = frame) => {
    const aspect = ASPECTS.find(a => a.id === aspectId)
    if (!aspect?.ratio) return null
    return aspect.ratio === 'original' ? 1 : aspect.ratio * f.h / f.w
  }
  const chooseAspect = id => update({ aspect: id, crop: fitAspect(ratioFor(id)) })
  const rotateLeft = () => update(e => {
    if (!preview.current) return {}
    const quarter = (e.quarter + (e.flipX !== e.flipY ? 1 : 3)) % 4
    const f = orientedSize(preview.current.width, preview.current.height, quarter)
    return { quarter, crop: fitAspect(ratioFor(e.aspect, f)) }
  })
  const flipX = () => update(e => ({ flipX: !e.flipX, crop: { ...e.crop, x: 1 - e.crop.x - e.crop.w } }))
  const flipY = () => update(e => ({ flipY: !e.flipY, crop: { ...e.crop, y: 1 - e.crop.y - e.crop.h } }))
  const resetCrop = () => update({ crop: DEFAULT_EDIT.crop, aspect: 'free', quarter: 0, flipX: false, flipY: false, angle: 0 })
  const geometryChanged = !sameEdit({ c: edit.crop, q: edit.quarter, x: edit.flipX, y: edit.flipY, a: edit.angle }, { c: DEFAULT_EDIT.crop, q: 0, x: false, y: false, a: 0 })

  async function chooseBackground(file) {
    if (!file) return
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) { setError('Choose a PNG, JPEG or WebP background.'); return }
    const objectUrl = URL.createObjectURL(file)
    try {
      const image = await loadEditableImage(objectUrl)
      const asset = scaledCopy(image, 1024).toDataURL('image/webp', 0.85)
      setBackground({ asset, fill: 'image' }); setError('')
    } catch { setError('This background image couldn’t be opened.') }
    finally { URL.revokeObjectURL(objectUrl) }
  }
  function brushPoint(event) {
    const rect = event.currentTarget.getBoundingClientRect()
    return sourcePoint((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height, edit, full.current.naturalWidth, full.current.naturalHeight)
  }
  function brushStart(event) {
    if (!edit.background.on || brushMode === 'off' || saving || comparing) return
    event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId)
    const stroke = { mode: brushMode, size: brushSize, points: [brushPoint(event)] }
    strokeDrag.current = { id: event.pointerId, stroke }
    setBackground({ strokes: [...edit.background.strokes, stroke].slice(-500) })
  }
  function brushMove(event) {
    const drag = strokeDrag.current
    if (!drag || drag.id !== event.pointerId || drag.stroke.points.length >= 2000) return
    const points = [...drag.stroke.points, brushPoint(event)]
    drag.stroke = { ...drag.stroke, points }
    setBackground({ strokes: [...edit.background.strokes.slice(0, -1), drag.stroke] })
  }

  function selectErase(event) {
    if (event.button !== 0 || saving || comparing || status !== 'ready') return
    event.preventDefault()
    const rect = event.currentTarget.getBoundingClientRect()
    const u = (event.clientX - rect.left) / rect.width, v = (event.clientY - rect.top) / rect.height
    event.currentTarget.setPointerCapture(event.pointerId)
    eraseDrag.current = { rect, u, v, id: event.pointerId }
    setEraseSelection(null)
  }
  function moveErase(event) {
    const drag = eraseDrag.current
    if (!drag || drag.id !== event.pointerId) return
    setEraseSelection(drawnCrop(drag.u, drag.v, (event.clientX - drag.rect.left) / drag.rect.width, (event.clientY - drag.rect.top) / drag.rect.height))
  }
  function eraseSelected() {
    if (!eraseSelection || saving) return
    const { x, y, w, h } = eraseSelection
    const points = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([u, v]) => sourcePoint(u, v, edit, full.current.naturalWidth, full.current.naturalHeight))
    update(e => ({ erasures: [...e.erasures, points] }))
    setEraseSelection(null)
  }

  /* crop dragging */
  function startDrag(e, handle) {
    if (drawingCrop) return
    e.preventDefault(); e.stopPropagation()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    drag.current = { handle, x: e.clientX, y: e.clientY, crop: edit.crop, id: e.pointerId }
  }
  function moveDrag(e) {
    const d = drag.current
    if (!d || d.id !== e.pointerId || !display.w) return
    if (d.handle === 'draw') {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4 && !d.moved) return
      d.moved = true
      update({ aspect: 'free', crop: drawnCrop(d.u, d.v, (e.clientX - d.rect.left) / d.rect.width, (e.clientY - d.rect.top) / d.rect.height) })
      return
    }
    const crop = resizeCrop(d.crop, d.handle, (e.clientX - d.x) / display.w, (e.clientY - d.y) / display.h, ratioFor(edit.aspect))
    update({ crop })
  }
  function startSelection(e) {
    if (!drawingCrop || e.button !== 0) return
    e.preventDefault()
    const rect = e.currentTarget.getBoundingClientRect()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { handle: 'draw', id: e.pointerId, x: e.clientX, y: e.clientY, u: (e.clientX - rect.left) / rect.width, v: (e.clientY - rect.top) / rect.height, rect, crop: edit.crop, aspect: edit.aspect }
  }
  const endDrag = e => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    if (e.type === 'pointercancel') update({ crop: d.crop, ...(d.handle === 'draw' ? { aspect: d.aspect } : {}) })
    if (d.handle === 'draw' && d.moved) setDrawingCrop(false)
    drag.current = null
  }
  function cropKey(e, handle) {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
    e.preventDefault(); e.stopPropagation()
    const step = e.shiftKey ? .05 : .01
    update({ crop: resizeCrop(edit.crop, handle, e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0, e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0, ratioFor(edit.aspect)) })
  }

  /* closing & saving */
  const requestClose = () => { if (saving) return; cancelBackground(); if (dirty) setConfirmDiscard(true); else onClose() }
  async function save(mode) {
    if (backgroundBusy || backgroundImageBusy || saving || status !== 'ready' || (edit.background.on && edit.background.fill === 'image' && !backgroundImage)) return
    setSaveMenu(false); setSaving(mode); setError('')
    try {
      const recipe = { ...edit, baseVersion: baseVersion.current, background: { ...edit.background, maskData: backgroundMask?.toDataURL('image/png') || '' } }
      if (new TextEncoder().encode(JSON.stringify(recipe)).length > 2_000_000) throw new Error('This edit is too large to save. Remove an adjustment or some brush refinements and try again.')
      const { type, name, copyName } = outputFormat(item.contentType, item.filename, (edit.erasures.length > 0 || (edit.background.on && edit.background.fill === 'transparent')))
      const blob = await exportBlob(full.current, edit, params, type, backgroundMask, backgroundImage, localMaskImages)
      const file = new File([blob], mode === 'copy' ? copyName : name, { type })
      onSaved(await saveEditedPhoto(item, file, recipe, mode), mode)
    } catch (e) { setError(e.message); setSaving(null) }
  }

  function onKeyDown(e) {
    e.stopPropagation()
    const mod = e.metaKey || e.ctrlKey
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (!local.cancelGesture()) e.shiftKey ? redo() : undo() }
    else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); if (!local.cancelGesture()) redo() }
  }

  const activeDef = ADJUSTMENTS.find(a => a.key === active)
  const filterActive = edit.filter.id !== 'none'

  const expandedTools = tab === 'filters' || (tab === 'adjust' && (adjustTool !== 'basic' || showHistogram))
  return <dialog ref={dialog} className={'editor' + (expandedTools ? ' ed-expanded-tools' : '')} aria-label={'Edit ' + item.filename} tabIndex={-1}
    onKeyDown={onKeyDown} onCancel={e => { e.preventDefault(); if (saveMenu) setSaveMenu(false); else if (confirmDiscard) setConfirmDiscard(false); else requestClose() }}>
    <header className="ed-top">
      <button className="ed-text-button" onClick={requestClose} disabled={!!saving}>Cancel</button>
      <div className="ed-history">
        <button className="ed-icon" aria-label="Undo" title="Undo (Ctrl+Z)" onClick={undo} disabled={!canUndo || !!saving}><Undo2 size={20} /></button>
        <button className="ed-icon" aria-label="Reset all edits" title="Reset all edits" disabled={!!saving || status !== 'ready' || sameEdit(edit, DEFAULT_EDIT)} onClick={() => setEdit(DEFAULT_EDIT)}><RotateCcw size={20} /></button>
        <button className="ed-icon" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" onClick={redo} disabled={!canRedo || !!saving}><Redo2 size={20} /></button>
        <button className={'ed-icon' + (comparing ? ' on' : '')} aria-label="Hold to compare with original" title="Hold to compare" disabled={status !== 'ready'}
          onPointerDown={() => setComparing(true)} onPointerUp={() => setComparing(false)} onPointerLeave={() => setComparing(false)} onPointerCancel={() => setComparing(false)}
          onKeyDown={e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); setComparing(true) } }} onKeyUp={() => setComparing(false)}
          onContextMenu={e => e.preventDefault()}><Eye size={20} /></button>
        <button className={'ed-icon' + (split ? ' on' : '')} aria-label="Split before and after" title="Split before and after" aria-pressed={split} disabled={status !== 'ready' || !splitAllowed} onClick={() => setSplit(value => !value)}><Columns2 size={20} /></button>
      </div>
      <div className="ed-save">
        <button className="ed-primary" onClick={() => setSaveMenu(v => !v)} disabled={!dirty || !!saving || backgroundBusy || backgroundImageBusy || (edit.background.on && edit.background.fill === 'image' && !backgroundImage) || status !== 'ready'} aria-haspopup="menu" aria-expanded={saveMenu}>
          {saving ? <CameraSpinner size={19} inherit decorative /> : <Check size={17} />}{saving ? 'Saving…' : 'Save'}
        </button>
        {saveMenu && <div className="ed-menu" role="menu">
          <button role="menuitem" onClick={() => save('copy')} autoFocus><Copy size={18} /><span><strong>Save as copy</strong><small>Keeps the original untouched</small></span></button>
          <button role="menuitem" onClick={() => save('replace')}><Save size={18} /><span><strong>Replace original</strong><small>Overwrites this photo</small></span></button>
        </div>}
      </div>
    </header>

    <div className="ed-stage" ref={stage} onPointerDown={() => saveMenu && setSaveMenu(false)}>
      {status === 'loading' && <div className="ed-status" role="status"><CameraSpinner size={64} inherit decorative /><span>Opening photo…</span></div>}
      {status === 'error' && <div className="ed-status"><span>{error}</span><button className="ed-primary" onClick={onClose}>Close</button></div>}
      <div onPointerDown={tab === 'background' ? brushStart : undefined} onPointerMove={tab === 'background' ? brushMove : undefined} onPointerUp={() => { strokeDrag.current = null }} onPointerCancel={() => { strokeDrag.current = null }} className={'ed-canvas-wrap' + (tab === 'background' && brushMode !== 'off' ? ' ed-brush' : '') + (!comparing && (edit.erasures.length > 0 || (edit.background.on && edit.background.fill === 'transparent')) ? ' ed-transparent' : '')} style={{ width: display.w, height: display.h, visibility: status === 'ready' ? 'visible' : 'hidden', ...(selecting && !comparing ? { transform: `translate(${local.pan.x}px, ${local.pan.y}px) scale(${local.zoom})` } : {}) }}>
        <canvas ref={canvas} aria-label={comparing ? 'Original photo' : 'Edited photo preview'} role="img" />
        {selecting && !comparing && status === 'ready' && <LocalSelectionOverlay local={local} display={display} canvasWidth={canvas.current?.width || 1} disabled={!!saving} />}
        {showSplit && <>
          <canvas ref={beforeCanvas} className="ed-before-canvas" style={{ clipPath: `inset(0 ${100 - splitPosition}% 0 0)` }} aria-label="Before editing, aligned with the current crop" role="img" />
          <span className="ed-split-line" style={{ left: splitPosition + '%' }} aria-hidden="true" />
          <div className="ed-split-control"><span>Before</span><input type="range" min="0" max="100" value={splitPosition} aria-label="Before and after split position" onChange={event => setSplitPosition(Number(event.target.value))} /><span>After</span></div>
        </>}
        {tab === 'eraser' && !comparing && <div className="ed-erase-layer" aria-label="Drag to select an area to erase" onPointerDown={selectErase} onPointerMove={moveErase} onPointerUp={event => { moveErase(event); eraseDrag.current = null }} onPointerCancel={() => { eraseDrag.current = null; setEraseSelection(null) }}>
          {eraseSelection && <div className="ed-erase-selection" style={{ left: eraseSelection.x * 100 + '%', top: eraseSelection.y * 100 + '%', width: eraseSelection.w * 100 + '%', height: eraseSelection.h * 100 + '%' }} />}
        </div>}
        {comparing && <span className="ed-badge">Original</span>}
        {cropping && !comparing && <div className={'ed-crop-layer' + (drawingCrop ? ' drawing' : '')} onPointerDown={startSelection} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}>
          <div className="ed-crop" style={{ left: edit.crop.x * 100 + '%', top: edit.crop.y * 100 + '%', width: edit.crop.w * 100 + '%', height: edit.crop.h * 100 + '%' }}
            tabIndex={0} role="group" aria-label="Crop selection. Drag to move or use arrow keys." aria-describedby="crop-help" onKeyDown={e => { if (e.target === e.currentTarget) cropKey(e, 'move') }} onPointerDown={e => startDrag(e, 'move')}>
            <span className="ed-grid" aria-hidden="true"><i /><i /><i /><i /></span>
            {Object.entries({ nw: 'top left', ne: 'top right', sw: 'bottom left', se: 'bottom right', n: 'top', s: 'bottom', e: 'right', w: 'left' }).map(([h, label]) => <button type="button" key={h} aria-label={'Resize crop ' + label} className={'ed-handle ' + h} onKeyDown={e => cropKey(e, h)} onPointerDown={e => startDrag(e, h)} />)}
          </div>
        </div>}
      </div>
      {error && status === 'ready' && <div className="ed-error" role="alert">{error}</div>}
    </div>

    <section className="ed-panel" aria-label="Editing tools">
      <div className="ed-tool" data-tool={tab}>
        {tab === 'eraser' && <div className="ed-background-tools">
          <p className="ed-hint">Drag around an object. Erase the selection to transparency (PNG).</p>
          <div className="ed-background-actions">
            <button className="ed-primary" disabled={!eraseSelection || !!saving} onClick={eraseSelected}><Eraser size={18} />Erase selection</button>
            <button className="ed-ratio" disabled={!eraseSelection || !!saving} onClick={() => setEraseSelection(null)}>Clear selection</button>
            <button className="ed-ratio" disabled={!edit.erasures.length || !!saving} onClick={() => update({ erasures: [] })}>Restore erased areas</button>
          </div>
          <p className="ed-hint" role="status">{eraseSelection ? 'Selection ready to erase.' : edit.erasures.length ? 'Erased. Undo to restore, or Save to keep.' : 'Select an area on the photo to begin.'}</p>
        </div>}
        {tab === 'watermark' && <div className="ed-text-tools">
          <label>Watermark<input maxLength={90} value={edit.watermark.value} placeholder="© Your name" onChange={e => update({ watermark: { ...edit.watermark, value: e.target.value } })} /></label>
          <SettingPicker label="Watermark setting" options={[
            { id: 'size', label: 'Size', control: <Slider label="Watermark size" value={edit.watermark.size} min={1} max={12} format={v => v + '%'} onChange={size => update({ watermark: { ...edit.watermark, size } })} /> },
            { id: 'opacity', label: 'Opacity', control: <Slider label="Watermark opacity" value={edit.watermark.opacity} min={10} max={100} format={v => v + '%'} onChange={opacity => update({ watermark: { ...edit.watermark, opacity } })} /> },
            { id: 'position', label: 'Position', control: <label>Position<select value={edit.watermark.position} onChange={e => update({ watermark: { ...edit.watermark, position: e.target.value } })}>{['bottom-right', 'bottom-left', 'top-right', 'top-left'].map(position => <option key={position} value={position}>{position.replace('-', ' ')}</option>)}</select></label> },
            { id: 'color', label: 'Color', control: <label>Color<input type="color" value={edit.watermark.color} onChange={e => update({ watermark: { ...edit.watermark, color: e.target.value } })} /></label> },
            { id: 'export', label: 'Export size', control: <label>Export size<select value={edit.export.maxSide} onChange={e => update({ export: { maxSide: Number(e.target.value) } })}><option value="0">Full size · up to 16 MP</option><option value="4096">4096 px</option><option value="2400">2400 px</option><option value="1600">1600 px</option><option value="1080">1080 px</option></select></label> },
          ]} />
        </div>}
        {tab === 'background' && <div className="ed-background-tools">
          {backgroundBusy ? <div className="ed-background-progress"><span role="status"><CameraSpinner size={20} inherit decorative />{backgroundProgress}</span><button className="ed-secondary" onClick={cancelBackground}>Cancel removal</button></div>
            : <button className="ed-primary" onClick={edit.background.on ? () => setBackground({ on: false }) : removeBackground} disabled={status !== 'ready' || !!saving}><Scissors size={18} />{edit.background.on ? 'Restore background' : 'Remove background'}</button>}
          {!edit.background.on && !backgroundBusy && <p className="ed-hint">Best with portraits. First use downloads the tool; processing runs on your device.</p>}
          {edit.background.on && <SettingPicker label="Background setting" options={[
            { id: 'fill', label: 'Background fill', control: <div className="ed-background-fill"><label>Fill<select value={edit.background.fill} disabled={!!saving} onChange={e => setBackground({ fill: e.target.value })}><option value="transparent">Transparent · PNG</option><option value="color">Solid color</option><option value="blur">Blur background</option>{edit.background.asset && <option value="image">Uploaded image</option>}</select></label>{edit.background.fill === 'color' && <label>Color<input type="color" aria-label="Background color" value={edit.background.color} onChange={e => setBackground({ color: e.target.value })} /></label>}{edit.background.fill === 'blur' && <Slider label="Background blur" value={edit.background.blur} min={5} max={100} onChange={blur => setBackground({ blur })} />}</div> },
            { id: 'upload', label: 'Upload background', control: <label>Background image<input type="file" accept="image/png,image/jpeg,image/webp" disabled={!!saving} onChange={e => { chooseBackground(e.target.files?.[0]); e.target.value = '' }} /></label> },
            { id: 'brush', label: 'Refine edges', control: <><label>Brush<select aria-label="Refine background edges" value={brushMode} disabled={!!saving} onChange={e => setBrushMode(e.target.value)}><option value="off">Pan / view</option><option value="restore">Restore brush</option><option value="erase">Erase brush</option></select></label>{brushMode !== 'off' && <Slider label="Brush size" value={brushSize} min={1} max={25} format={v => v + '%'} onChange={setBrushSize} />}</> },
            { id: 'reset', label: 'Reset brush strokes', control: <button className="ed-ratio" disabled={!!saving || !edit.background.strokes.length} onClick={() => setBackground({ strokes: [] })}>Reset brush strokes</button> },
          ]} />}
        </div>}
        {tab === 'text' && <div className="ed-text-tools">
          <label>Caption<textarea aria-label="Photo caption" rows={1} maxLength={240} value={edit.text.value} onChange={e => setText({ value: e.target.value })} placeholder="Add a caption" /></label>
          <SettingPicker label="Text setting" options={[
            { id: 'size', label: 'Size', control: <Slider label="Text size" value={edit.text.size} min={2} max={20} format={v => v + '%'} onChange={size => setText({ size })} /> },
            { id: 'x', label: 'Horizontal position', control: <Slider label="Horizontal position" value={edit.text.x} min={0} max={100} format={v => v + '%'} onChange={x => setText({ x })} /> },
            { id: 'y', label: 'Vertical position', control: <Slider label="Vertical position" value={edit.text.y} min={0} max={100} format={v => v + '%'} onChange={y => setText({ y })} /> },
            { id: 'color', label: 'Color', control: <label>Caption color<input type="color" aria-label="Caption color" value={edit.text.color} onChange={e => setText({ color: e.target.value })} /></label> },
            { id: 'remove', label: 'Remove caption', control: <button className="ed-ratio" disabled={!edit.text.value} onClick={() => update({ text: DEFAULT_EDIT.text })}>Remove caption</button> },
          ]} />
        </div>}
        {tab === 'auto' && <div className="ed-auto">
          <button className={'ed-auto-toggle' + (edit.auto.on ? ' on' : '')} aria-pressed={edit.auto.on} onClick={() => update(e => ({ auto: { ...e.auto, on: !e.auto.on } }))} disabled={!autoParams}>
            <Sparkles size={20} /><span><strong>Auto-enhance</strong><small>{edit.auto.on ? 'Balanced light, contrast and colour' : 'One tap to fix light and colour'}</small></span>
            <span className="ed-switch" aria-hidden="true" />
          </button>
          {edit.auto.on && <Slider label="Strength" value={edit.auto.strength} min={0} max={100} format={v => v + '%'} onChange={v => update(e => ({ auto: { ...e.auto, strength: v } }))} />}
        </div>}

        {tab === 'adjust' && <>
          <div className="ed-adjust-mode"><label>Adjustment<select aria-label="Adjustment group" value={adjustTool} onChange={event => { local.cancelGesture(); setAdjustTool(event.target.value) }}><option value="basic">Light and detail</option><option value="levels">Levels</option><option value="curves">Curves</option><option value="mixer">Color mixer</option><option value="local">Selective editing</option></select></label>
            <label className="ed-check"><input type="checkbox" checked={showHistogram} onChange={event => setShowHistogram(event.target.checked)} />Histogram</label>
          </div>
          {showHistogram && <Histogram value={histogramValue} />}
          {adjustTool === 'local' ? <LocalAdjustmentControls local={local} disabled={status !== 'ready' || !!saving} portraitBusy={backgroundBusy} onPortrait={() => removeBackground('local')} onCancelPortrait={cancelBackground} /> : adjustTool !== 'basic' ? <fieldset className="ed-color-fieldset" disabled={status !== 'ready' || !!saving}><legend className="visually-hidden">Advanced color controls</legend><ColorControls tool={adjustTool} edit={edit} onChange={update} /></fieldset> : <>
          <Slider key={active} label={activeDef.label} value={edit.adjust[active]} min={activeDef.min} max={activeDef.max} onChange={v => setAdjust(active, v)} onReset={() => setAdjust(active, 0)} />
          <OverflowTools className="ed-strip ed-adjustments" role="group" aria-label="Adjustments">
            {ADJUSTMENTS.map(a => {
              const Icon = ICONS[a.key]
              const value = edit.adjust[a.key]
              return <button key={a.key} className={'ed-chip' + (active === a.key ? ' selected' : '') + (value ? ' changed' : '')} aria-pressed={active === a.key} onClick={() => setActive(a.key)}>
                <span className="ed-chip-icon"><Icon size={19} /></span><span>{a.label}</span>
              </button>
            })}
          </OverflowTools>
          </>}
        </>}

        {tab === 'filters' && <>
          <details className="ed-preset-details"><summary>Personal presets</summary><PersonalPresets edit={edit} onChange={setEdit} disabled={status !== 'ready' || !!saving} /></details>
          {filterActive ? <Slider label={FILTERS.find(f => f.id === edit.filter.id).label + ' intensity'} value={edit.filter.strength} min={0} max={100} format={v => v + '%'} onChange={v => update(e => ({ filter: { ...e.filter, strength: v } }))} />
            : <p className="ed-hint">Pick a look. You can fine-tune it afterwards.</p>}
          <OverflowTools className="ed-strip" role="group" aria-label="Filters">
            {FILTERS.map(f => <button key={f.id} className={'ed-filter' + (edit.filter.id === f.id ? ' selected' : '')} aria-pressed={edit.filter.id === f.id} onClick={() => update({ filter: { id: f.id, strength: edit.filter.id === f.id ? edit.filter.strength : 100 } })}>
              {thumbs[f.id] ? <img src={thumbs[f.id]} alt="" /> : <span className="ed-filter-ph" />}<span>{f.label}</span>
            </button>)}
          </OverflowTools>
        </>}

        {tab === 'crop' && <>
          <div className="ed-crop-help"><button className={'ed-ratio' + (drawingCrop ? ' selected' : '')} aria-pressed={drawingCrop} onClick={() => setDrawingCrop(value => !value)}>Draw selection</button><p id="crop-help">{drawingCrop ? 'Drag across the photo to draw a new free crop.' : 'Drag the grid to move. Drag a corner or edge to resize.'}</p></div>
          <Slider label="Straighten" value={edit.angle} min={-45} max={45} format={v => (v > 0 ? '+' : '') + v + '°'} onChange={v => update({ angle: v })} onReset={() => update({ angle: 0 })} />
          <OverflowTools className="ed-strip" role="group" aria-label="Crop tools">
            <button className="ed-chip" onClick={rotateLeft}><span className="ed-chip-icon"><RotateCcw size={19} /></span><span>Rotate</span></button>
            <button className="ed-chip" onClick={flipX}><span className="ed-chip-icon"><FlipHorizontal2 size={19} /></span><span>Flip</span></button>
            <button className="ed-chip" onClick={flipY}><span className="ed-chip-icon"><FlipVertical2 size={19} /></span><span>Flip V</span></button>
            <span className="ed-divider" aria-hidden="true" />
            {ASPECTS.map(a => <button key={a.id} className={'ed-ratio' + (edit.aspect === a.id ? ' selected' : '')} aria-pressed={edit.aspect === a.id} onClick={() => chooseAspect(a.id)}>{a.label}</button>)}
            <span className="ed-divider" aria-hidden="true" />
            <button className="ed-ratio" onClick={resetCrop} disabled={!geometryChanged}>Reset</button>
          </OverflowTools>
        </>}
      </div>

      <OverflowTools as="nav" className="ed-tabs" aria-label="Tool">
        {TABS.map(([key, label, Icon]) => {
          const marked = key === 'auto' ? edit.auto.on : key === 'adjust' ? Object.values(edit.adjust).some(Boolean) || hasColorChanges(edit) || !!edit.localAdjustments.length : key === 'filters' ? filterActive : key === 'eraser' ? !!edit.erasures.length : key === 'text' ? !!edit.text.value : key === 'background' ? edit.background.on : key === 'watermark' ? !!edit.watermark.value : geometryChanged
          return <button key={key} aria-label={label} aria-pressed={tab === key} className={tab === key ? 'selected' : ''} onClick={() => { local.cancelGesture(); setTab(key); setEraseSelection(null) }}>
            <span className="ed-tab-icon"><Icon size={21} />{marked && <i className="ed-dot" />}</span><span>{label}</span>
          </button>
        })}
      </OverflowTools>
    </section>

    {confirmDiscard && <div className="ed-confirm" role="alertdialog" aria-label="Discard changes?">
      <div>
        <strong>Discard your edits?</strong>
        <p>Your changes to this photo will be lost.</p>
        <div className="ed-confirm-actions">
          <button className="ed-secondary" onClick={() => setConfirmDiscard(false)} autoFocus>Keep editing</button>
          <button className="ed-danger" onClick={onClose}><X size={17} />Discard</button>
        </div>
      </div>
    </div>}
  </dialog>
}
