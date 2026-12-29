import test from 'node:test'
import assert from 'node:assert/strict'
import { cognitoPasskeyUrl, createPasskeys } from '../src/ui/passkeys.js'

const PAGE = 'https://example.com/passkeys'
function setup({ user = { access_token: 'token', profile: { sub: 'me' } }, pages = [{ Credentials: [] }], status = 200 } = {}) {
  const calls = { redirects: 0, callbacks: 0, requests: [] }, values = new Map()
  const manager = {
    getUser: async () => user,
    removeUser: async () => { user = null },
    signinRedirect: async () => { calls.redirects++ },
    signinRedirectCallback: async () => { calls.callbacks++; user = { access_token: 'token', profile: { sub: 'me' } } },
  }
  const storage = { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k) }
  const request = async (url, options) => {
    calls.requests.push({ url, target: options.headers['X-Amz-Target'].split('.')[1], body: JSON.parse(options.body) })
    return { ok: status === 200, json: async () => status === 200 ? pages.shift() ?? {} : { __type: 'NotAuthorizedException' } }
  }
  return { calls, passkeys: createPasskeys({ manager, endpoint: 'https://cognito.example/', request, storage }) }
}
const credential = (id, at = 1) => ({ CredentialId: id, FriendlyCredentialName: 'Phone ' + id, CreatedAt: at })

test('the page for adding a passkey gets a registered return URL', () => {
  const url = new URL(cognitoPasskeyUrl('https://auth.example.com/', 'client', 'https://example.com'))
  assert.equal(url.origin + url.pathname, 'https://auth.example.com/passkeys/add')
  assert.equal(url.searchParams.get('client_id'), 'client')
  assert.equal(url.searchParams.get('redirect_uri'), PAGE)
})
test('without its own sign-in the page asks for one and reads nothing', async () => {
  const { calls, passkeys } = setup({ user: null })
  assert.equal(await passkeys.open(PAGE, 'me'), null)
  assert.equal(calls.redirects, 1)
  assert.equal(calls.requests.length, 0)
})
test('the sign-in code is spent once, even when the page opens twice', async () => {
  const { calls, passkeys } = setup({ user: null })
  await Promise.all([passkeys.open(PAGE + '?code=1&state=2', 'me'), passkeys.open(PAGE + '?code=1&state=2', 'me')])
  assert.equal(calls.callbacks, 1)
  assert.equal(calls.redirects, 0)
})
test('all pages are listed, newest first', async () => {
  const { calls, passkeys } = setup({ pages: [{ Credentials: [credential('a', 1)], NextToken: 'n' }, { Credentials: [credential('b', 2)] }] })
  const { passkeys: found, added } = await passkeys.open(PAGE, 'me')
  assert.deepEqual(found.map(p => p.id), ['b', 'a'])
  assert.equal(found[0].createdAt.getTime(), 2000)
  assert.equal(calls.requests[1].body.NextToken, 'n')
  assert.equal(added, undefined)
})
test('returning from the add page tells whether a passkey was added', async () => {
  const { passkeys } = setup({ pages: [{ Credentials: [credential('a'), credential('b')] }, { Credentials: [credential('a')] }, { Credentials: [credential('a')] }] })
  passkeys.remember([{ id: 'a' }])
  assert.equal((await passkeys.open(PAGE, 'me')).added, true)
  passkeys.remember([{ id: 'a' }])
  assert.equal((await passkeys.open(PAGE + '?result=invalid_session', 'me')).added, false)
  assert.equal((await passkeys.open(PAGE, 'me')).added, undefined)
})
test('another account cannot be managed from this session', async () => {
  const { calls, passkeys } = setup()
  await assert.rejects(passkeys.open(PAGE, 'someone-else'), /different account/)
  assert.equal(calls.requests.length, 0)
})
test('removing names the passkey, and an expired token asks for a new sign-in', async () => {
  const { calls, passkeys } = setup()
  await passkeys.remove('a')
  assert.equal(calls.requests[0].target, 'DeleteWebAuthnCredential')
  assert.equal(calls.requests[0].body.CredentialId, 'a')
  const expired = setup({ status: 400 })
  await assert.rejects(expired.passkeys.remove('a'), /sign in again/)
  assert.equal(await expired.passkeys.open(PAGE, 'me'), null)
  assert.equal(expired.calls.redirects, 1)
})
