/*
 * Listing, adding and removing one's own passkeys.
 *
 * Cognito only allows this with a token that could also change other parts of the account. The everyday session does not
 * get that permission: this page signs in again through its own app client and keeps the short-lived token in memory. The
 * extra sign-in passes straight through while Cognito's own session lasts.
 */
import { InMemoryWebStorage, UserManager, WebStorageStateStore } from 'oidc-client-ts'
import { supportsPasskeys } from './auth.js'

const env = import.meta.env || {}
export const PASSKEYS_PATH = '/passkeys'
const BEFORE = 'stillroom-passkeys-before'

/** Cognito's page for adding a passkey. It needs the sign-in cookie of the login domain. */
export function cognitoPasskeyUrl(loginUrl, clientId, origin) {
  return loginUrl.replace(/\/+$/, '') + '/passkeys/add?' + new URLSearchParams({ client_id: clientId, redirect_uri: origin + PASSKEYS_PATH })
}

/** `storage` survives the trip to Cognito's page, so the return can tell whether a passkey was really added. */
export function createPasskeys({ manager, endpoint, request = (...args) => fetch(...args), storage }) {
  let completing = null

  async function call(operation, body) {
    const user = await manager.getUser()
    let response
    try {
      response = await request(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': 'AWSCognitoIdentityProviderService.' + operation },
        body: JSON.stringify({ AccessToken: user?.access_token, ...body }),
      })
    } catch (e) { throw new Error('Could not reach the sign-in service. Check your connection and try again.', { cause: e }) }
    if (response.ok) return response.json().catch(() => ({}))
    const type = (await response.json().catch(() => ({}))).__type
    if (type === 'NotAuthorizedException') { await manager.removeUser(); throw new Error('For your security, please sign in again to manage passkeys.') }
    throw new Error('Your passkeys could not be loaded or changed. Please try again.')
  }

  async function list() {
    const found = []
    let next
    do {
      const page = await call('ListWebAuthnCredentials', next ? { NextToken: next } : {})
      found.push(...(page.Credentials || []))
      next = page.NextToken
    } while (next)
    return found.map(c => ({ id: c.CredentialId, name: c.FriendlyCredentialName || 'Passkey', createdAt: c.CreatedAt ? new Date(c.CreatedAt * 1000) : null }))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
  }

  return {
    /**
     * Opens the page at `url`, which may be the return from Cognito. Null means the browser is on its way to sign in.
     * `added` is true or false after an attempt to add a passkey, otherwise undefined.
     */
    async open(url, accountId) {
      const params = new URL(url).searchParams
      if (params.has('state') && (params.has('code') || params.has('error'))) {
        // The code works once, so repeat calls share one result.
        if (completing?.url !== url) completing = { url, result: manager.signinRedirectCallback(url) }
        try { await completing.result }
        catch (e) { throw new Error('Sign-in did not complete. Please try again.', { cause: e }) }
      }
      const user = await manager.getUser()
      if (!user || user.expired) {
        try { await manager.signinRedirect() }
        catch (e) { throw new Error('Could not reach the sign-in service. Check your connection and try again.', { cause: e }) }
        return null
      }
      if (user.profile?.sub !== accountId) {
        await manager.removeUser()
        throw new Error('You signed in with a different account. Sign out of Stillroom, then sign in with the account whose passkeys you want to manage.')
      }
      const passkeys = await list()
      const before = storage.getItem(BEFORE)
      storage.removeItem(BEFORE)
      return { passkeys, added: before === null ? undefined : passkeys.some(p => !JSON.parse(before).includes(p.id)) }
    },
    remember(passkeys) { storage.setItem(BEFORE, JSON.stringify(passkeys.map(p => p.id))) },
    async remove(id) { await call('DeleteWebAuthnCredential', { CredentialId: id }) },
  }
}

const clientId = env.VITE_COGNITO_PASSKEY_CLIENT_ID
export const passkeysEnabled = !!(env.VITE_COGNITO_AUTHORITY && clientId) && supportsPasskeys(env.VITE_COGNITO_LOGIN_URL) && typeof PublicKeyCredential !== 'undefined'

const passkeys = passkeysEnabled ? createPasskeys({
  endpoint: new URL(env.VITE_COGNITO_AUTHORITY).origin + '/',
  storage: window.sessionStorage,
  manager: new UserManager({
    authority: env.VITE_COGNITO_AUTHORITY,
    client_id: clientId,
    redirect_uri: location.origin + PASSKEYS_PATH,
    response_type: 'code',
    scope: 'openid aws.cognito.signin.user.admin',
    automaticSilentRenew: false,
    userStore: new WebStorageStateStore({ store: new InMemoryWebStorage() }),
  }),
}) : null

export const openPasskeys = (url, accountId) => passkeys.open(url, accountId)
export const removePasskey = id => passkeys.remove(id)
export function addPasskey(current) {
  passkeys.remember(current)
  location.assign(cognitoPasskeyUrl(env.VITE_COGNITO_LOGIN_URL, clientId, location.origin))
}
