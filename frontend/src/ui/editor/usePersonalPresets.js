import { useEffect, useState } from 'react'
import { api } from '../api.js'
import { colorLook } from './personalPresets.js'

export function usePersonalPresets() {
  const [presets, setPresets] = useState([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    const abort = new AbortController()
    setBusy(true); setError('')
    api('/api/editor-presets', { signal: abort.signal }).then(setPresets)
      .catch(e => { if (!abort.signal.aborted) setError(e.message) })
      .finally(() => { if (!abort.signal.aborted) setBusy(false) })
    return () => abort.abort()
  }, [reload])

  async function save(name, edit) {
    setBusy(true); setError('')
    try {
      const preset = await api('/api/editor-presets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, look: colorLook(edit) }) })
      setPresets(previous => [preset, ...previous]); return preset
    } catch (e) { setError(e.message); return null }
    finally { setBusy(false) }
  }
  async function remove(id) {
    setBusy(true); setError('')
    try {
      await api('/api/editor-presets/' + id, { method: 'DELETE' })
      setPresets(previous => previous.filter(preset => preset.id !== id)); return true
    } catch (e) { setError(e.message); return false }
    finally { setBusy(false) }
  }
  return { presets, error, busy, save, remove, retry: () => setReload(value => value + 1) }
}
