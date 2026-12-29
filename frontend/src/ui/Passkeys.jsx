import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { KeyRound } from 'lucide-react'
import { PageLoader } from './CameraSpinner.jsx'
import { useAccount } from './AuthGate.jsx'
import { PASSKEYS_PATH, addPasskey, openPasskeys, passkeysEnabled, removePasskey } from './passkeys.js'

const MAX_PASSKEYS = 20 // Cognito's limit per person

export function PasskeysPage({ Dialog, Hero, ErrorNotice, notify }) {
  const account = useAccount(), navigate = useNavigate()
  const available = passkeysEnabled && !!account
  const [passkeys, setPasskeys] = useState(null), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [removing, setRemoving] = useState(null), [busy, setBusy] = useState(false)
  const load = useCallback(async (url, isActive = () => true) => {
    setError('')
    try {
      const result = await openPasskeys(url, account.id)
      if (!result || !isActive()) return
      setPasskeys(result.passkeys)
      if (result.added !== undefined) setNotice(result.added ? 'Passkey added. You can use it the next time you sign in.' : 'No passkey was added.')
    } catch (e) { if (!isActive()) return; setError(e.message) }
    navigate(PASSKEYS_PATH, { replace: true }) // drop the one-time sign-in code from the address
  }, [account?.id, navigate])
  useEffect(() => {
    if (!available) return
    let active = true
    load(window.location.href, () => active)
    return () => { active = false }
  }, [available, load])
  const retry = () => { setPasskeys(null); load(window.location.origin + PASSKEYS_PATH) }

  async function remove() {
    setBusy(true); setError('')
    try {
      await removePasskey(removing.id)
      setPasskeys(previous => previous.filter(p => p.id !== removing.id)); setRemoving(null); setNotice(''); notify('Passkey removed')
    } catch (e) { setRemoving(null); setError(e.message) }
    finally { setBusy(false) }
  }

  if (!available) return <main id="main" className="page"><Hero title="Passkeys" description="Passkeys are not available here or in this browser. You can sign in with an emailed code."><Link to="/photos" className="button secondary">Back to photos</Link></Hero></main>
  return <main id="main" className="page">
    <Hero title="Passkeys" description="Sign in with your fingerprint, face or device PIN. An emailed code always works too.">
      <button className="button primary" disabled={!passkeys || !!error || passkeys.length >= MAX_PASSKEYS} onClick={() => addPasskey(passkeys)}><KeyRound size={18} />Add a passkey</button>
    </Hero>
    <ErrorNotice message={error} retry={retry} />
    {notice && <p role="status">{notice}</p>}
    {!passkeys ? !error && <PageLoader label="Loading your passkeys…" />
      : !passkeys.length ? <p>You have no passkeys yet.</p>
      : <ul className="trash-list">{passkeys.map(passkey => <li key={passkey.id}>
        <div><strong>{passkey.name}</strong>{passkey.createdAt && <span>Added {passkey.createdAt.toLocaleDateString(undefined, { dateStyle: 'medium' })}</span>}</div>
        <button className="button danger" aria-label={'Remove ' + passkey.name} onClick={() => setRemoving(passkey)}>Remove</button>
      </li>)}</ul>}
    {removing && <Dialog title="Remove this passkey?" description={'“' + removing.name + '” can no longer be used to sign in. You can still sign in with an emailed code. Your device may keep showing the passkey until you delete it there too.'} close={() => { if (!busy) setRemoving(null) }} busy={busy}>
      <div className="dialog-actions"><button className="button secondary" disabled={busy} onClick={() => setRemoving(null)}>Cancel</button><button className="button danger" disabled={busy} onClick={remove}>{busy ? 'Removing…' : 'Remove'}</button></div>
    </Dialog>}
  </main>
}
