import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Copy, UserPlus } from 'lucide-react'
import { api } from './api.js'
import { useAccount } from './AuthGate.jsx'

const STATUS = {
  READY: 'Ready to sign in',
  WAITING: 'Waiting for them to confirm their email',
  EXPIRED: 'Confirmation link expired',
}
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const invitation = email => 'I’ve added you to Stillroom.\n\n'
  + '1. Open the email from Amazon Web Services (check spam too) and click its link within 24 hours. It confirms your address so we can send you codes.\n'
  + '2. Then go to ' + location.origin + ' and sign in with ' + email + '. You’ll get a one-time code by email.'

/** Admins only; the API enforces it. */
export function PeoplePage({ Dialog, Hero, ErrorNotice, notify }) {
  const account = useAccount()
  const [people, setPeople] = useState([]), [loading, setLoading] = useState(true), [error, setError] = useState('')
  const [busy, setBusy] = useState(false), [adding, setAdding] = useState(false), [invited, setInvited] = useState(null), [removing, setRemoving] = useState(null)
  const reload = async () => {
    setError('')
    try { setPeople(await api('/api/admin/users', { cache: 'no-store' })) }
    catch (e) { setError(e.message) }
    finally { setLoading(false) }
  }
  useEffect(() => { if (account?.admin) reload() }, [account?.admin])
  async function act(path, options, done) {
    setBusy(true); setError('')
    try { await api('/api/admin/users/' + path, options); await reload(); done() }
    catch (e) { setError(e.message) }
    finally { setBusy(false) }
  }
  if (!account?.admin) return <main id="main" className="page"><Hero title="People" description="Only an admin can manage who signs in."><Link to="/albums" className="button secondary">Back to albums</Link></Hero></main>
  return <main id="main" className="page">
    <Hero title="People" description="Everyone here can sign in and manages only their own albums. Admins see and manage all albums."><button className="button primary" onClick={() => setAdding(true)}><UserPlus size={18} />Add person</button></Hero>
    {!removing && <ErrorNotice message={error} retry={reload} />}
    {loading ? <p role="status">Loading people…</p> : <ul className="trash-list">{people.map(person => {
      const self = person.id === account.id
      return <li key={person.id}>
        <div><strong>{person.email}</strong><span>{[person.admin && 'Admin', self && 'You', person.enabled ? STATUS[person.emailStatus] : 'Access turned off'].filter(Boolean).join(' · ')}</span></div>
        {person.enabled && person.emailStatus === 'WAITING' && <button className="button secondary" disabled={busy} onClick={() => setInvited(person.email)}>Show instructions</button>}
        {person.enabled && person.emailStatus !== 'READY' && <button className="button secondary" disabled={busy} onClick={() => act(person.id + '/confirmation', { method: 'POST' }, () => notify('New confirmation link sent'))}>Resend link</button>}
        {!self && <button className="button secondary" disabled={busy} onClick={() => act(person.id + '/enabled', json('PUT', { enabled: !person.enabled }), () => notify(person.enabled ? 'Access turned off. An open session can last up to an hour.' : 'Access turned on'))}>{person.enabled ? 'Turn off access' : 'Turn on access'}</button>}
        {!self && <button className="button danger" disabled={busy} onClick={() => { setError(''); setRemoving(person) }}>Remove</button>}
      </li>
    })}</ul>}
    {adding && <AddDialog Dialog={Dialog} close={() => setAdding(false)} onAdded={person => { setAdding(false); if (person.emailStatus === 'READY') notify(person.email + ' can sign in now'); else setInvited(person.email); reload() }} />}
    {invited && <InvitationDialog Dialog={Dialog} email={invited} close={() => setInvited(null)} notify={notify} />}
    {removing && <Dialog title="Remove this person?" description={removing.email + ' will no longer be able to sign in. People who still have albums cannot be removed; delete their albums first or turn off their access instead.'} close={() => { if (!busy) { setRemoving(null); setError('') } }} busy={busy}>
      {error && <p className="operation-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button className="button secondary" disabled={busy} onClick={() => { setRemoving(null); setError('') }}>Cancel</button><button className="button danger" disabled={busy} onClick={() => act(removing.id, { method: 'DELETE' }, () => { setRemoving(null); notify('Person removed') })}>Remove</button></div>
    </Dialog>}
  </main>
}

function AddDialog({ Dialog, close, onAdded }) {
  const [email, setEmail] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  async function submit(event) {
    event.preventDefault(); setBusy(true); setError('')
    try { onAdded(await api('/api/admin/users', json('POST', { email }))) }
    catch (e) { setError(e.message); setBusy(false) }
  }
  return <Dialog title="Add person" description="Amazon Web Services will email them a link to confirm their address. They can sign in once they click it." close={close} busy={busy}>
    <form onSubmit={submit}>
      <label className="field">Email address<input type="email" required maxLength={254} autoComplete="off" autoCapitalize="none" data-autofocus value={email} onChange={e => setEmail(e.target.value)} /></label>
      {error && <p className="operation-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button secondary" disabled={busy} onClick={close}>Cancel</button><button className="button primary" disabled={busy}>{busy ? 'Adding…' : 'Add person'}</button></div>
    </form>
  </Dialog>
}

function InvitationDialog({ Dialog, email, close, notify }) {
  const text = invitation(email), field = useRef(null)
  async function copy() {
    try { await navigator.clipboard.writeText(text); notify('Message copied') }
    catch { field.current.select() }
  }
  return <Dialog title="Tell them what to expect" description={'The confirmation email to ' + email + ' comes from Amazon, not Stillroom. Send them this message so they recognise it.'} close={close}>
    <label className="field">Message<textarea ref={field} readOnly rows={9} value={text} /></label>
    <div className="dialog-actions"><button className="button secondary" onClick={close}>Done</button><button className="button primary" onClick={copy}><Copy size={16} />Copy message</button></div>
  </Dialog>
}
