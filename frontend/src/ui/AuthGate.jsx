import { createContext, useContext, useEffect, useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { Camera, LogIn } from 'lucide-react'
import { PageLoader } from './CameraSpinner.jsx'
import { CALLBACK_PATH, PASSKEY_DONE_PATH, PASSKEY_PATH, addPasskey, authEnabled, completeSignIn, currentUser, onSignedOut, openPasskeyPage, passkeysEnabled, signIn } from './auth.js'

const Account = createContext(null)
/** `{ id, email, admin }` of the signed-in user, or null when sign-in is off or the page is public. */
export const useAccount = () => useContext(Account)

/** Shows the app only to signed-in users. Share links stay public. */
export default function AuthGate({ children }) {
  const { pathname } = useLocation()
  if (!authEnabled || pathname.startsWith('/share/')) return children
  if (pathname === CALLBACK_PATH) return <Callback />
  if (pathname === PASSKEY_DONE_PATH) return <PasskeyDone />
  return <RequireSignIn>{pathname === PASSKEY_PATH ? <PasskeySetup /> : children}</RequireSignIn>
}

function RequireSignIn({ children }) {
  const { pathname, search } = useLocation()
  const [state, setState] = useState({ status: 'checking' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    const stop = onSignedOut(() => { if (active) setState({ status: 'out', message: 'Your session has ended. Sign in again to continue.' }) })
    currentUser()
      .then(user => { if (active) setState(previous => user ? { status: 'in', account: { id: user.profile?.sub, email: user.profile?.email, admin: !!user.profile?.['cognito:groups']?.includes('admin') } } : previous.status === 'out' ? previous : { status: 'out' }) })
      .catch(e => { if (active) setState({ status: 'error', message: e.message }) })
    return () => { active = false; stop() }
  }, [attempt])
  if (state.status === 'checking') return <PageLoader label="Opening your library…" />
  if (state.status === 'in') return <Account.Provider value={state.account}>{children}</Account.Provider>
  if (state.status === 'error') return <SignInScreen message={state.message} label="Try again" onSubmit={() => { setState({ status: 'checking' }); setAttempt(value => value + 1) }} />
  return <SignInScreen message={state.message} onSubmit={() => signIn(pathname + search)} />
}

function PasskeySetup() {
  useEffect(() => { if (passkeysEnabled) openPasskeyPage() }, [])
  return passkeysEnabled ? <PageLoader label="Opening passkey setup…" /> : <Navigate replace to="/" />
}

/** Cognito reports the lack of its own session here; without a word the user would think a passkey was added. */
function PasskeyDone() {
  const expired = new URLSearchParams(useLocation().search).get('result') === 'invalid_session'
  return expired ? <SignInScreen message="No passkey was added. Sign in again to add one." onSubmit={addPasskey} /> : <Navigate replace to="/" />
}

function Callback() {
  const navigate = useNavigate()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    completeSignIn(window.location.href)
      .then(path => { if (active) navigate(path, { replace: true }) })
      .catch(e => { console.error('Sign-in failed', e); if (active) setError('Sign-in did not complete. Please try again.') })
    return () => { active = false }
  }, [navigate])
  return error ? <SignInScreen message={error} onSubmit={() => signIn('/')} /> : <PageLoader label="Signing you in…" />
}

function SignInScreen({ message, label = passkeysEnabled ? 'Sign in' : 'Sign in with email', onSubmit }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit() {
    setBusy(true); setError('')
    try { await onSubmit() }
    catch { setBusy(false); setError('Could not reach the sign-in service. Check your connection and try again.') }
  }
  return <main id="main" className="sign-in"><div className="sign-in-card">
    <span className="brand-mark"><Camera size={28} /></span>
    <h1>Stillroom</h1>
    <p>Your photos, kept private. {passkeysEnabled ? 'Use a passkey or a one-time code sent by email.' : 'We’ll email you a one-time code.'} There’s no password to remember.</p>
    {(error || message) && <p className="sign-in-message" role="alert">{error || message}</p>}
    <button className="button primary" onClick={submit} disabled={busy}><LogIn size={18} />{busy ? 'Opening…' : label}</button>
  </div></main>
}
