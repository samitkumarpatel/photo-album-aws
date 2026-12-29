import test from 'node:test'
import assert from 'node:assert/strict'
import { PASSKEY_PATH, SignedOutError, cognitoLogoutUrl, cognitoPasskeyUrl, createSession, safeReturnPath, supportsPasskeys } from '../src/ui/auth.js'
import { needsToken } from '../src/ui/api.js'

const user = (access_token, expires_in = 3600, refresh_token = 'refresh') => ({ access_token, expires_in, refresh_token })
function fakeManager(stored, silent) {
  const calls = { silent: 0, removed: 0 }
  return {
    calls,
    getUser: async () => stored,
    removeUser: async () => { calls.removed++; stored = null },
    signinSilent: async () => { calls.silent++; await new Promise(resolve => setTimeout(resolve, 5)); return (stored = silent()) },
    set: value => { stored = value },
  }
}

test('the token only goes to our own signed-in routes', () => {
  assert.equal(needsToken('/api/albums'), true)
  assert.equal(needsToken('/api/shared/abc/photos/1'), false)
  for (const url of ['https://bucket.s3.amazonaws.com/api/x?X-Amz-Signature=1', 'https://your-task.dev/photo-album/a.jpg?Policy=1', '//evil.example/api/albums', '/other', 'blob:x'])
    assert.equal(needsToken(url), false, url)
})
test('return paths stay on this site', () => {
  assert.equal(safeReturnPath('/albums/1?x=2'), '/albums/1?x=2')
  for (const path of ['//evil.example', '/\\evil.example', 'https://evil.example', '/\t/evil.example', 'javascript:alert(1)', '/auth/callback?code=1', undefined, null])
    assert.equal(safeReturnPath(path), '/', String(path))
})
test('a valid token is used without renewing', async () => {
  const manager = fakeManager(user('a'))
  assert.equal(await createSession({ manager }).accessToken(), 'a')
  assert.equal(manager.calls.silent, 0)
})
test('concurrent requests share one renewal', async () => {
  const manager = fakeManager(user('old', 10), () => user('new'))
  const session = createSession({ manager })
  assert.deepEqual(await Promise.all([session.accessToken(), session.accessToken(), session.accessToken()]), ['new', 'new', 'new'])
  assert.equal(manager.calls.silent, 1)
})
test('a rejected token is replaced even when it looks valid', async () => {
  const manager = fakeManager(user('rejected'), () => user('new'))
  assert.equal(await createSession({ manager }).accessToken('rejected'), 'new')
})
test('a tab that waited for the lock uses the session another tab renewed', async () => {
  const manager = fakeManager(user('old', 10), () => assert.fail('must not renew twice'))
  const lock = async (name, run) => { manager.set(user('from-other-tab')); return run() }
  assert.equal(await createSession({ manager, lock }).accessToken(), 'from-other-tab')
})
test('a refused refresh token ends the session; a network failure keeps it', async () => {
  let ended = 0
  const refused = fakeManager(user('old', 0), () => { throw Object.assign(new Error('no'), { error: 'invalid_grant' }) })
  const session = createSession({ manager: refused, onSignedOut: () => ended++ })
  await assert.rejects(session.accessToken(), SignedOutError)
  assert.equal(refused.calls.removed, 1)
  assert.equal(ended, 1)
  const offline = fakeManager(user('old', 0), () => { throw new TypeError('Failed to fetch') })
  await assert.rejects(createSession({ manager: offline }).accessToken(), /Could not reach/)
  assert.equal(offline.calls.removed, 0)
})
test('no session means signed out, without an error for the page check', async () => {
  assert.equal(await createSession({ manager: fakeManager(null) }).currentUser(), null)
  assert.equal(await createSession({ manager: fakeManager(user('old', 0, null)) }).currentUser(), null)
})
test('the one-time callback code is redeemed once', async () => {
  let calls = 0
  const manager = { signinRedirectCallback: async () => { calls++; return { state: { returnTo: '/photos' } } } }
  const session = createSession({ manager })
  assert.deepEqual(await Promise.all([session.completeSignIn('u'), session.completeSignIn('u')]), ['/photos', '/photos'])
  assert.equal(calls, 1)
})
test('sign-out uses the Cognito URL format', () => {
  assert.equal(cognitoLogoutUrl('https://x.auth.eu-north-1.amazoncognito.com/', 'id', 'https://your-task.dev'),
    'https://x.auth.eu-north-1.amazoncognito.com/logout?client_id=id&logout_uri=https%3A%2F%2Fyour-task.dev%2F')
})

test('the passkey page gets a registered return URL', () => {
  const url = new URL(cognitoPasskeyUrl('https://auth.example.com/', 'client', 'https://example.com'))
  assert.equal(url.origin + url.pathname, 'https://auth.example.com/passkeys/add')
  assert.equal(url.searchParams.get('client_id'), 'client')
  assert.equal(url.searchParams.get('redirect_uri'), 'https://example.com/auth/passkey/done')
})

test('passkeys are only offered on our own login domain', () => {
  assert.equal(supportsPasskeys('https://auth.example.com'), true)
  assert.equal(supportsPasskeys('https://prefix.auth.eu-north-1.amazoncognito.com'), false)
  assert.equal(supportsPasskeys(undefined), false)
})

test('sign-in can return to the passkey setup page', () => {
  assert.equal(safeReturnPath(PASSKEY_PATH), PASSKEY_PATH)
})
