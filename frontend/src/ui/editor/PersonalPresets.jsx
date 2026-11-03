import { useState } from 'react'
import { usePersonalPresets } from './usePersonalPresets.js'
import { applyPersonalPreset } from './personalPresets.js'

export default function PersonalPresets({ edit, onChange, disabled }) {
  const library = usePersonalPresets()
  const [selected, setSelected] = useState('')
  const [name, setName] = useState('')
  return <div className="ed-personal-presets">
    <label>Personal preset<select aria-label="Personal preset" value={selected} disabled={disabled || library.busy} onChange={event => setSelected(event.target.value)}>
      <option value="">{library.busy ? 'Loading presets…' : 'Choose a saved look'}</option>
      {library.presets.map(preset => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
    </select></label>
    <div className="ed-preset-actions">
      <button className="ed-ratio" disabled={disabled || library.busy || !selected} onClick={() => {
        const preset = library.presets.find(value => value.id === selected)
        if (preset) onChange(applyPersonalPreset(edit, preset.look))
      }}>Apply preset</button>
      <button className="ed-text-button" disabled={disabled || library.busy || !selected} onClick={async () => { if (await library.remove(selected)) setSelected('') }}>Delete preset</button>
    </div>
    <form onSubmit={async event => {
      event.preventDefault()
      const preset = await library.save(name.trim(), edit)
      if (preset) { setName(''); setSelected(preset.id) }
    }}>
      <label>Save current look<input aria-label="Preset name" placeholder="Name this look" value={name} maxLength={60} disabled={disabled || library.busy} onChange={event => setName(event.target.value)} /></label>
      <button className="ed-ratio" disabled={disabled || library.busy || !name.trim()}>Save preset</button>
    </form>
    <p className="ed-hint">Saves color and tone settings for use on other photos and in batch editing.</p>
    {library.error && <p className="ed-hint" role="alert">{library.error} <button className="ed-text-button" disabled={library.busy} onClick={library.retry}>Retry loading</button></p>}
  </div>
}
