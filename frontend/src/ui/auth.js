/*
 * Cognito sign-in: authorization code with PKCE on Cognito's hosted pages, which email a one-time code.
 *
 * The VITE_COGNITO_* values are public and set by the deployment workflow. Without them sign-in is off, so local
 * development needs no AWS account.
 */
import { UserManager, WebStorageStateStore } from 'oidc-client-ts'

const env = import.meta.env || {}
export const CALLBACK_PATH = '/auth/callback'
/** Signed-in users who open this are sent to Cognito's page for adding a passkey, which returns them to PASSKEY_DONE_PATH. */
export const PASSKEY_PATH = '/auth/passkey'
export const PASSKEY_DONE_PATH = '/auth/passkey/done'
// Renew this long before expiry, so a request never leaves with a token that expires on the way.
const RENEW_BEFORE_SECONDS = 60

export class SignedOutError extends Error {
  constructor() { super('Your session has ended. Please sign in again.'); this.name = 'SignedOutError'; this.status = 401 }
}

/** Only same-site paths, so a crafted link cannot send someone elsewhere after sign-in. */
export function safeReturnPath(path) {
  if (typeof path !== 'string' || !/^\/(?![/\\])/.test(path) || /[\u0000-\u001f\\]/.test(path) || path.startsWith(CALLBACK_PATH)) return '/'
  return path
}

/** Session logic over an oidc-client-ts UserManager. `lock` serialises renewals across tabs. */
export function createSession({ manager, lock = (name, run) => run(), onSignedOut = () => {} }) {
  let renewing = null
  let completing = null
  const usable = user => !!user?.access_token && (user.expires_in ?? 0) > RENEW_BEFORE_SECONDS

  async function renew(rejectedToken) {
    // Refresh tokens rotate, so two tabs must not spend the same one: whoever waits finds the new session in storage.
    return lock('stillroom-token-renewal', async () => {
      const user = await manager.getUser()
      if (usable(user) && user.access_token !== rejectedToken) return user
      if (!user?.refresh_token) return null
      return manager.signinSilent()
    })
  }

  async function signedOut() {
    await manager.removeUser()
    onSignedOut()
    throw new SignedOutError()
  }

  return {
    /** The signed-in user, renewed if needed, or null. */
    async currentUser() {
      const user = await manager.getUser()
      if (!user || usable(user)) return user
      try { await this.accessToken(); return await manager.getUser() }
      catch (e) { if (e instanceof SignedOutError) return null; throw e }
    },

    /** A valid access token. Pass the token the API rejected to force a new one. Throws SignedOutError when the session is over. */
    async accessToken(rejectedToken) {
      const current = await manager.getUser()
      if (usable(current) && current.access_token !== rejectedToken) return current.access_token
      renewing ??= renew(rejectedToken).finally(() => { renewing = null })
      let user
      try { user = await renewing }
      catch (e) {
        // The server refused the refresh token (`error` is an OAuth code). Anything else is a network problem: keep the session.
        if (e?.error) return signedOut()
        throw new Error('Could not reach the sign-in service. Check your connection and try again.', { cause: e })
      }
      return user?.access_token || signedOut()
    },

    signIn(returnTo) { return manager.signinRedirect({ state: { returnTo: safeReturnPath(returnTo) } }) },

    /** Finishes the redirect back from Cognito and returns where to go. The code works once, so repeat calls share one result. */
    completeSignIn(url) {
      completing ??= manager.signinRedirectCallback(url).then(user => safeReturnPath(user.state?.returnTo))
      return completing
    },

    async signOut(logoutUrl, navigate) {
      try { await manager.revokeTokens(['refresh_token']) } catch { /* sign out here even when offline */ }
      await manager.removeUser()
      navigate(logoutUrl)
    },
  }
}

/** Cognito's sign-out URL is not the OIDC standard one: it wants client_id and logout_uri. */
export function cognitoLogoutUrl(loginUrl, clientId, origin) {
  return loginUrl.replace(/\/+$/, '') + '/logout?' + new URLSearchParams({ client_id: clientId, logout_uri: origin + '/' })
}

/** Cognito's page for adding a passkey. It needs the sign-in cookie of the login domain. */
export function cognitoPasskeyUrl(loginUrl, clientId, origin) {
  return loginUrl.replace(/\/+$/, '') + '/passkeys/add?' + new URLSearchParams({ client_id: clientId, redirect_uri: origin + PASSKEY_DONE_PATH, response_type: 'code', scope: 'openid email' })
}

/** Passkeys are tied to the login domain, so they are only offered once that is our own (see the Cognito stack). */
export const supportsPasskeys = loginUrl => !!loginUrl && !new URL(loginUrl).hostname.endsWith('.amazoncognito.com')

export const authEnabled = !!(env.VITE_COGNITO_AUTHORITY && env.VITE_COGNITO_CLIENT_ID && env.VITE_COGNITO_LOGIN_URL)

const listeners = new Set()
/** Runs `listener` when a request finds that the session has ended. Returns an unsubscribe function. */
export function onSignedOut(listener) { listeners.add(listener); return () => listeners.delete(listener) }

const session = authEnabled ? createSession({
  manager: new UserManager({
    authority: env.VITE_COGNITO_AUTHORITY,
    client_id: env.VITE_COGNITO_CLIENT_ID,
    redirect_uri: location.origin + CALLBACK_PATH,
    response_type: 'code',
    scope: 'openid email',
    automaticSilentRenew: false, // renewed on demand, under a lock
    userStore: new WebStorageStateStore({ store: window.localStorage }), // shared by tabs, so a new tab needs no new code
  }),
  lock: (name, run) => navigator.locks ? navigator.locks.request(name, run) : run(),
  onSignedOut: () => listeners.forEach(listener => listener()),
}) : null

export const currentUser = () => session ? session.currentUser() : Promise.resolve(null)
export const signIn = returnTo => session.signIn(returnTo)
export const passkeysEnabled = authEnabled && supportsPasskeys(env.VITE_COGNITO_LOGIN_URL) && typeof PublicKeyCredential !== 'undefined'
/**
 * Goes through sign-in first: Cognito's own session is shorter than ours and is needed to add a passkey. While it lasts
 * this passes straight through, otherwise it asks for a code.
 */
export const addPasskey = () => session.signIn(PASSKEY_PATH)
export const openPasskeyPage = () => location.replace(cognitoPasskeyUrl(env.VITE_COGNITO_LOGIN_URL, env.VITE_COGNITO_CLIENT_ID, location.origin))
export const completeSignIn = url => session.completeSignIn(url)
export const signOut = () => session.signOut(
  cognitoLogoutUrl(env.VITE_COGNITO_LOGIN_URL, env.VITE_COGNITO_CLIENT_ID, location.origin), url => location.assign(url))
export const accessToken = rejected => session ? session.accessToken(rejected) : Promise.resolve(null)
