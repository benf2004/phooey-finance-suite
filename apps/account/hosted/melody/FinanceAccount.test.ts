import { readFileSync } from 'node:fs'
import type { Database } from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import app from 'index'
import { adapterConfig } from 'configs'
import { getApp, postSignInRequest } from 'tests/identity'
import { migrate, mock, mockedKV } from 'tests/mock'

const endpoint = 'https://finance-internal.invalid/account'
const email = 'owner@example.test'
const authId = crypto.randomUUID()
const password = 'OldPassword1!'
const identity = { authId, email }
const create = { action: 'create', ...identity, password }
let db: Database
const post = (body: object, url = endpoint) =>
  app.request(url, { method: 'POST', body: JSON.stringify(body) }, { ...mock(db), PHOOEY_EMAIL: { send: mail }, PHOOEY_SENDER_ADDRESS: 'hi@example.test' })

const mail = vi.fn(async (_message: EmailMessageBuilder) => ({ messageId: 'test' }))

beforeEach(async () => {
  mail.mockReset()
  db = await migrate()
  db.exec(readFileSync(new URL('./client.sql', import.meta.url), 'utf8'))
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })))
})

afterEach(async () => {
  db.close()
  await mockedKV.empty()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Finance account service', () => {
  it.each(['Apple', 'Google'])('checks active verified %s profiles by subject only', async provider => {
    const login = { action: 'provider-login', provider: provider.toLowerCase(), subject: 'provider-id' }
    expect((await post({ ...login, email })).status).toBe(409)
    db.prepare(`INSERT INTO "user" (authId, email, emailVerified, socialAccountType, socialAccountId)
      VALUES (?, ?, 1, ?, 'provider-id')`).run(authId, email, provider)
    expect(await (await post(login)).json()).toEqual({ subject: 'provider-id' })
    expect((await post({ ...login, provider: provider === 'Apple' ? 'google' : 'apple' })).status).toBe(409)
    for (const change of ['emailVerified=0', 'emailVerified=1, isActive=0']) {
      db.exec('UPDATE "user" SET ' + change)
      expect((await post(login)).status).toBe(409)
    }
  })

  it.each(['apple', 'google'])('provisions a verified %s link only once', async provider => {
    const login = { action: 'provider-login', provider, subject: 'link-id' }
    expect((await post(login)).status).toBe(409)
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await post({ ...login, action: 'provider-link', email })).status).toBe(200)
    }
    expect(await (await post(login)).json()).toEqual({ subject: 'link-id' })
    expect(db.prepare('SELECT email FROM "user" WHERE socialAccountId=?').all('link-id')).toEqual([{ email }])
  })

  it.each(['Apple', 'Google'])('creates one verified %s profile only on explicit signup', async provider => {
    const signup = { action: 'provider-signup', provider: provider.toLowerCase(), subject: 'new-user', email }
    const login = { action: 'provider-login', provider: signup.provider, subject: signup.subject }
    expect((await post(login)).status).toBe(409)
    expect((await post({ ...signup, email: 'invalid' })).status).toBe(409)
    expect(db.prepare('SELECT * FROM "user"').all()).toEqual([])
    for (const input of [signup, signup, login]) {
      expect(await (await post(input)).json()).toEqual({ subject: signup.subject })
    }
    if (provider === 'Google') {
      expect((await post({ ...signup, email: 'another@example.test' })).status).toBe(409)
    }
    expect(db.prepare('SELECT email,emailVerified,password,socialAccountType,socialAccountId FROM "user"').all())
      .toEqual([{ email, emailVerified: 1, password: null, socialAccountType: provider, socialAccountId: signup.subject }])
    db.exec('UPDATE "user" SET isActive=0')
    expect((await post(signup)).status).toBe(409)
  })

  it.each([
    ['prior@privaterelay.appleid.com', 1],
    ['prior@example.test', 1],
    [email, 0],
    [null, 0],
  ] as const)('refreshes the same Apple subject during signup (previous email %s, verified %i)', async (prior, verified) => {
    db.prepare(`INSERT INTO "user" (authId,email,emailVerified,socialAccountType,socialAccountId)
      VALUES (?, ?, ?, 'Apple', 'returning')`).run(authId, prior, verified)
    db.prepare(`INSERT INTO "user" (authId,email,emailVerified,password)
      VALUES ('separate', ?, 0, 'unchanged')`).run(email)
    const signup = { action: 'provider-signup', provider: 'apple', subject: 'returning', email }
    expect((await post({ ...signup, email: '' })).status).toBe(409)
    await post({ ...signup, action: 'provider-login' })
    const get = () => db.prepare('SELECT email,emailVerified FROM "user" WHERE authId=?').get(authId)
    expect(get()).toEqual({ email: prior, emailVerified: verified })
    for (const attempt of [signup, signup, { ...signup, action: 'provider-login' }]) {
      expect(await (await post(attempt)).json()).toEqual({ subject: 'returning' })
    }
    expect(get()).toEqual({ email, emailVerified: 1 })
    expect(db.prepare('SELECT authId,password,emailVerified FROM "user" WHERE authId<>?').all(authId))
      .toEqual([{ authId: 'separate', password: 'unchanged', emailVerified: 0 }])
  })

  it.each(['isActive=0', "linkedAuthId='other'", "password='existing'"])('blocks Apple profile refresh with %s', async change => {
    db.prepare(`INSERT INTO "user" (authId,email,emailVerified,socialAccountType,socialAccountId)
      VALUES (?, 'prior@example.test', 1, 'Apple', 'returning')`).run(authId)
    db.exec('UPDATE "user" SET ' + change)
    expect((await post({ action: 'provider-signup', provider: 'apple', subject: 'returning', email })).status).toBe(409)
    expect(db.prepare('SELECT email FROM "user"').all()).toEqual([{ email: 'prior@example.test' }])
  })

  it('notifies the owner after a social method changes without emailing credentials', async () => {
    expect((await post({ action: 'notify', email, provider: 'google', change: 'linked' })).ok).toBe(true)
    const message = mail.mock.calls[0][0]
    expect(message.to).toEqual([email])
    expect(message.subject).toContain('Google sign-in was linked')
    expect(message.html).not.toContain(password)
  })

  it('closes only the linked identity and accepts retries', async () => {
    expect((await post(create)).ok).toBe(true)
    const other = crypto.randomUUID()
    expect((await post({ ...create, authId: other, email: 'other@example.test' })).ok).toBe(true)
    for (let i = 0; i < 2; i++) expect((await post({ action: 'close', authId })).ok).toBe(true)
    expect(db.prepare('SELECT authId FROM "user" WHERE authId=?').get(authId)).toBeUndefined()
    expect(db.prepare('SELECT authId FROM "user" WHERE authId=?').get(other)).toBeDefined()
  })

  it('only serves the private POST URL', async () => {
    for (const url of ['https://finance.phooey.foo/account', '/identity/v1/account', endpoint + '?test']) {
      expect((await post({ action: 'send', email, purpose: 'password' }, url)).status).toBe(404)
    }
    expect((await app.request(endpoint, {}, { ...mock(db), PHOOEY_EMAIL: { send: mail }, PHOOEY_SENDER_ADDRESS: 'hi@example.test' })).ok).toBe(false)
    expect(mail).not.toHaveBeenCalled()
  })

  it.each([
    ['current', 'Approve the change to your sign-in email'],
    ['new', 'Confirm your new sign-in email'],
    ['password', 'Confirm your password change'],
  ])('sends a %s verification code through the branded mailer', async (purpose, title) => {
    const response = await post({ action: 'send', email, purpose })
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const { code } = await response.json() as { code: string }
    expect(code).toMatch(/^\d{6}$/)
    const message = mail.mock.calls[0][0]
    expect(message.to).toEqual([email])
    expect(message.subject).toContain(title)
    expect(message.html).toContain('phooey! finance')
    expect(message.text).toContain(code)
    expect(message.html).toContain(`>${code}<`)
    expect(message.html).toContain('expires in 10 minutes')
  })

  it('never returns a code for malformed requests or failed deliveries', async () => {
    expect((await post({ action: 'send', email: 'invalid', purpose: 'new' })).ok).toBe(false)
    expect((await post({ action: 'send', email, purpose: 'other' })).ok).toBe(false)
    expect(mail).not.toHaveBeenCalled()
    mail.mockRejectedValueOnce(new Error('Unavailable'))
    const result = await post({ action: 'send', email, purpose: 'new' })
    expect(result.status).toBe(503)
    expect(await result.json()).toEqual({ error: 'unavailable' })
  })

  it('keeps social logins separate and changes the sign-in email and password in place', async () => {
    const socialId = crypto.randomUUID()
    db.prepare(`INSERT INTO "user" (authId, email, emailVerified, socialAccountType, socialAccountId)
      VALUES (?, ?, 1, 'Google', 'google-id')`).run(socialId, email)
    expect(await (await post({ action: 'lookup', authId: socialId })).json()).toEqual({ error: 'stale' })
    expect(await (await post(create)).json()).toEqual(identity)
    expect(await (await post({ action: 'lookup', authId })).json()).toEqual(identity)
    const client = await getApp(db)
    const login = (email: string, password: string) => postSignInRequest(db, client, { email, password })
    expect((await login(email, password)).ok).toBe(true)

    const { id } = db.prepare('SELECT id FROM "user" WHERE authId=?').get(authId) as { id: number }
    const reset = `${adapterConfig.BaseKVKey.PasswordResetCode}-${id}`
    const token = `${adapterConfig.BaseKVKey.RefreshToken}-${id}.token`
    const newEmail = 'new@example.test'
    const newPassword = ' UpdatedPassword2! '
    for (const change of [
      { ...identity, action: 'email', newEmail: 'New@Example.test' },
      { authId, email: newEmail, action: 'password', password: newPassword },
    ]) {
      await mockedKV.put(reset, '123456')
      await mockedKV.put(token, 'existing')
      expect(await (await post(change)).json()).toEqual({ authId, email: newEmail })
      expect(await mockedKV.get(reset)).toBeNull()
      expect(await mockedKV.get(token)).toBeNull()
    }
    expect((await login(email, password)).ok).toBe(false)
    expect((await login(newEmail, password)).ok).toBe(false)
    expect((await login(newEmail, newPassword.trim())).ok).toBe(false)
    expect((await login(newEmail, newPassword)).ok).toBe(true)
    expect(db.prepare('SELECT email, password FROM "user" WHERE authId=?').get(socialId))
      .toEqual({ email, password: null })
  })

  it('rejects weak, reused, conflicting, disabled, unverified and stale credentials', async () => {
    expect((await post(create)).ok).toBe(true)
    const other = 'other@example.test'
    db.prepare('INSERT INTO "user" (authId, email) VALUES (?, ?)').run(crypto.randomUUID(), other)
    const change = { action: 'email', ...identity, newEmail: 'unused@example.test' }
    for (const [request, error] of [
      [{ ...create, authId: crypto.randomUUID() }, 'taken'],
      [{ ...create, action: 'password', password: 'weak' }, 'weak'],
      [{ ...create, action: 'password', password: 'É'.repeat(40) + 'aA1!' }, 'weak'],
      [{ ...create, action: 'password' }, 'same'],
      [{ ...change, newEmail: other }, 'taken'],
      [{ ...change, newEmail: email }, 'same'],
      [{ ...change, email: other }, 'stale'],
      [{ ...change, authId: crypto.randomUUID() }, 'stale'],
    ] as const) {
      const result = await post(request)
      expect(result.ok).toBe(false)
      expect(await result.json()).toEqual({ error })
    }
    for (const values of [[1, 0], [0, 1]]) {
      db.prepare('UPDATE "user" SET isActive=?, emailVerified=? WHERE authId=?').run(...values, authId)
      expect(await (await post(change)).json()).toEqual({ error: 'stale' })
    }
    expect(db.prepare('SELECT email FROM "user" WHERE authId=?').get(authId)).toEqual({ email })
  })
})
