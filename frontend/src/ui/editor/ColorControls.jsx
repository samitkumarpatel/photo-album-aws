import { useState } from 'react'
import { COLOR_RANGES, CURVE_INPUTS, DEFAULT_COLOR } from './colorControls.js'

function NumberControl({ label, value, min, max, step = 1, onChange }) {
  return <label className="ed-number-control"><span>{label}</span>
    <input aria-label={label} type="range" value={value} min={min} max={max} step={step} onChange={event => onChange(Number(event.target.value))} />
    <input aria-label={label + ' value'} type="number" value={value} min={min} max={max} step={step} onChange={event => {
      if (event.target.value !== '' && Number.isFinite(event.target.valueAsNumber)) onChange(Math.max(min, Math.min(max, event.target.valueAsNumber)))
    }} />
  </label>
}

export default function ColorControls({ tool, edit, onChange }) {
  const [range, setRange] = useState('blue')
  const [point, setPoint] = useState(2)
  if (tool === 'levels') return <div className="ed-color-controls">
    <NumberControl label="Black point" value={edit.levels.black} min={0} max={edit.levels.white - 1} onChange={black => onChange({ levels: { ...edit.levels, black } })} />
    <NumberControl label="White point" value={edit.levels.white} min={edit.levels.black + 1} max={255} onChange={white => onChange({ levels: { ...edit.levels, white } })} />
    <NumberControl label="Midtone gamma" value={edit.levels.gamma} min={.1} max={3} step={.01} onChange={gamma => onChange({ levels: { ...edit.levels, gamma } })} />
    <button className="ed-text-button" onClick={() => onChange({ levels: DEFAULT_COLOR.levels })}>Reset Levels</button>
  </div>
  if (tool === 'curves') return <div className="ed-color-controls">
    <svg className="ed-curve-chart" viewBox="0 0 255 255" role="img" aria-label="RGB composite tone curve. Edit points using the controls below.">
      <path d="M0 255L255 0 M64 0V255 M128 0V255 M192 0V255 M0 64H255 M0 128H255 M0 192H255" className="ed-chart-grid" />
      <polyline points={CURVE_INPUTS.map((x, i) => x + ',' + (255 - edit.curve[i])).join(' ')} />
      {CURVE_INPUTS.map((x, i) => <circle key={x} cx={x} cy={255 - edit.curve[i]} r={i === point ? 6 : 4} />)}
    </svg>
    <label>Curve point<select aria-label="Curve point" value={point} onChange={event => setPoint(Number(event.target.value))}>{['Blacks', 'Shadows', 'Midtones', 'Highlights', 'Whites'].map((label, i) => <option key={label} value={i}>{label} · input {CURVE_INPUTS[i]}</option>)}</select></label>
    <NumberControl label="Curve output" value={edit.curve[point]} min={0} max={255} onChange={value => onChange({ curve: edit.curve.map((y, i) => i === point ? value : y) })} />
    <button className="ed-text-button" onClick={() => onChange({ curve: DEFAULT_COLOR.curve })}>Reset Curves</button>
  </div>
  if (tool === 'mixer') return <div className="ed-color-controls">
    <label>Color range<select aria-label="Color range" value={range} onChange={event => setRange(event.target.value)}>{COLOR_RANGES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
    {['hue', 'saturation', 'lightness'].map(key => <NumberControl key={range + key} label={'Range ' + key} value={edit.hsl[range][key]} min={key === 'hue' ? -180 : -100} max={key === 'hue' ? 180 : 100} onChange={value => onChange({ hsl: { ...edit.hsl, [range]: { ...edit.hsl[range], [key]: value } } })} />)}
    <button className="ed-text-button" onClick={() => onChange({ hsl: { ...edit.hsl, [range]: DEFAULT_COLOR.hsl[range] } })}>Reset this color</button>
    <button className="ed-text-button" onClick={() => onChange({ hsl: DEFAULT_COLOR.hsl })}>Reset color mixer</button>
  </div>
  return null
}

export function Histogram({ value }) {
  if (!value) return null
  const max = Math.max(1, ...value.bins)
  return <div className="ed-histogram">
    <svg viewBox="0 0 256 64" role="img" aria-label="Luminance histogram of the edited preview">
      <path d={'M0 64 ' + value.bins.map((n, x) => `L${x} ${64 - n / max * 62}`).join(' ') + ' L255 64Z'} />
    </svg>
    <p>Clipped channels: <span>shadows {value.shadows.toFixed(1)}%</span> · <span>highlights {value.highlights.toFixed(1)}%</span></p>
  </div>
}
