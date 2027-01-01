import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Database } from 'better-sqlite3'
import app from 'index'
import { migrate, mock, mockedKV } from 'tests/mock'
import { getApp, insertUsers, postAuthorizeBody } from 'tests/identity'
import { adapterConfig, messageConfig, routeConfig } from 'configs'
import { EmailMfaTemplate } from 'templates'
import { cryptoUtil, requestUtil } from 'utils'
import { jwtService, userService } from 'services'

const signingKeys = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})
const schema = readFileSync(new URL('./client.sql', import.meta.url), 'utf8')
const email = 'new@example.test'
const password = 'Password1!'
const profile = { displayName: 'Aïcha Lane', businessName: 'Lemon & Lime' }
const { IdentityRoute, OauthRoute } = routeConfig
const { RequestError } = messageConfig
let db: Database
let originalEnv: NodeJS.ProcessEnv
let base: Awaited<ReturnType<typeof postAuthorizeBody>>

const mail = vi.fn(async (_message: EmailMessageBuilder) => ({ messageId: 'test' }))

beforeEach(async () => {
  mail.mockReset()
  db = await migrate()
  db.exec(schema)
  base = await postAuthorizeBody(await getApp(db))
  originalEnv = { ...process.env }
  const get = mockedKV.get.bind(mockedKV)
  vi.spyOn(mockedKV, 'get').mockImplementation(async (key: string) => {
    if (key === adapterConfig.BaseKVKey.JwtPrivateSecret) return signingKeys.privateKey
    if (key === adapterConfig.BaseKVKey.JwtPublicSecret) return signingKeys.publicKey
    return get(key)
  })
  Object.assign(process.env, {
    ENABLE_USER_ATTRIBUTE: true, ENABLE_NAMES: false, NAMES_IS_REQUIRED: false,
    ENABLE_EMAIL_VERIFICATION: true, ENABLE_USER_APP_CONSENT: false,
    ENFORCE_ONE_MFA_ENROLLMENT: [], ALLOW_PASSKEY_ENROLLMENT: false,
    EMAIL_MFA_IS_REQUIRED: false, OTP_MFA_IS_REQUIRED: false, SMS_MFA_IS_REQUIRED: false,
    SERVER_SESSION_EXPIRES_IN: 0,
  })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })))
})

afterEach(async () => {
  db.close()
  await mockedKV.empty()
  vi.unstubAllEnvs()
  Object.assign(process.env, originalEnv)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const post = (path: string, body: object) =>
  app.request(path, { method: 'POST', body: JSON.stringify(body) }, { ...mock(db), PHOOEY_EMAIL: { send: mail }, PHOOEY_SENDER_ADDRESS: 'hi@example.test' })
const signup = (body: object) => post(IdentityRoute.AuthorizeAccount, { ...base, email, ...body })
const send = (body: object = {}) => signup({ action: 'send', ...body })
const user = () => db.prepare('SELECT emailVerified FROM "user" WHERE email=?').get(email)
const wrongCode = (code: string) => code === '000000' ? '000001' : '000000'
const exchange = (code: string) => app.request(OauthRoute.Token, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    grant_type: 'authorization_code', code, code_verifier: 'abc',
    client_id: base.clientId, redirect_uri: base.redirectUri,
  }).toString(),
}, { ...mock(db), PHOOEY_EMAIL: { send: mail }, PHOOEY_SENDER_ADDRESS: 'hi@example.test' })

async function begin(action = 'send') {
  const result = await send({ action, email: '  New@Example.test ' })
  expect(result.status).toBe(200)
  expect(result.headers.get('Cache-Control')).toBe('no-store')
  const data = await result.json() as { challenge: string }
  expect(data).toEqual({ challenge: expect.any(String) })
  const message = mail.mock.calls.at(-1)![0]
  const mfaCode = message.html!.match(/>(\d{6})</)?.[1]
  if (!mfaCode) throw new Error('Missing six-digit verification code')
  return { message, form: { ...profile, password, challenge: data.challenge, mfaCode } }
}

const verify = ({ challenge, mfaCode, ...rest }: Awaited<ReturnType<typeof begin>>['form']) =>
  signup({ action: 'verify', challenge, mfaCode, ...rest })
async function verifiedForm(form: Awaited<ReturnType<typeof begin>>['form']) {
  const result = await signup({ action: 'verify', challenge: form.challenge, mfaCode: form.mfaCode })
  expect(result.status).toBe(200)
  const { ticket } = await result.json() as { ticket: string }
  expect(ticket).toBeTruthy()
  expect(user()).toBeUndefined()
  return { ...profile, password, ticket }
}

describe('Hosted Apple web callback', () => {
  const origin = 'https://account.phooey.foo'
  const redirectUri = origin + '/cloud/callback'
  const apple = 'https://appleid.apple.com'
  const service = 'test.phooey.web'
  const code = 'single+use/authorization.code'
  beforeEach(() => {
    db.prepare('UPDATE app SET redirectUris = ? WHERE clientId = ?').run(redirectUri, 'phooey-finance')
    Object.assign(process.env, {
      AUTH_SERVER_URL: origin, APPLE_AUTH_CLIENT_ID: service, APPLE_AUTH_CLIENT_SECRET: 'synthetic-secret\n',
    })
    Object.assign(base, { clientId: 'phooey-finance', redirectUri })
  })

  function callback(state: string) {
    return app.request(origin + IdentityRoute.AuthorizeApple, {
      method: 'POST',
      headers: { Origin: apple, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, state: JSON.stringify({ ...base, state, scopes: ['openid', 'profile'] }),
        id_token: 'untrusted-browser-token',
      }),
    }, { ...mock(db), PHOOEY_EMAIL: { send: mail }, PHOOEY_SENDER_ADDRESS: 'hi@example.test' })
  }

  it('exchanges the code with the Account return URL and preserves PKCE and link state', async () => {
    const email = 'member@privaterelay.appleid.com'
    const key = await cryptoUtil.secretToJwk(signingKeys.publicKey)
    const c = { env: mock(db) } as unknown as Parameters<typeof jwtService.signWithKid>[0]
    const idToken = await jwtService.signWithKid(c, {
      iss: apple, aud: service, sub: 'apple-user', email, email_verified: true,
      exp: Math.floor(Date.now() / 1000) + 300,
    })
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ id_token: idToken }))
      .mockResolvedValueOnce(Response.json({ keys: [key] }))
    const state = 'link-apple.' + 'x'.repeat(43)
    const res = await callback(state)
    expect(res.status).toBe(302)
    const [url, request] = vi.mocked(fetch).mock.calls[0]
    expect(url).toBe(apple + '/auth/token')
    expect(request).toMatchObject({ method: 'POST', redirect: 'manual' })
    expect(Object.fromEntries(new URLSearchParams(String(request?.body)))).toEqual({
      grant_type: 'authorization_code', client_id: service, client_secret: 'synthetic-secret',
      redirect_uri: origin + '/identity/v1/authorize-apple', code,
    })
    const target = new URL(res.headers.get('Location')!)
    expect(target.origin + target.pathname).toBe(redirectUri)
    expect(target.searchParams.get('state')).toBe(state)
    const token = await exchange(target.searchParams.get('code')!)
    expect(token.status).toBe(200)
    const { access_token } = await token.json() as { access_token: string }
    const info = await app.request(OauthRoute.Userinfo, {
      headers: { Authorization: 'Bearer ' + access_token },
    }, { ...mock(db), PHOOEY_EMAIL: { send: mail }, PHOOEY_SENDER_ADDRESS: 'hi@example.test' })
    expect(await info.json()).toMatchObject({
      socialAccountType: 'Apple', socialAccountId: 'apple-user', email, emailVerified: true,
    })
  })

  it.each([
    ['invalid_client', 503], ['invalid_grant', 401], ['invalid_request', 502], ['unknown', 502],
  ] as const)('fails closed on %s without echoing Apple data', async (error, status) => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error, error_description: code }, { status: 400 }))
    const res = await callback('x'.repeat(43))
    expect(res.status).toBe(status)
    expect(await res.text()).not.toContain(code)
    expect(res.headers.has('Location')).toBe(false)
    expect(fetch).toHaveBeenCalledOnce()
    expect(db.prepare('SELECT count(*) AS n FROM "user"').get()).toEqual({ n: 0 })
  })
})

describe('Finance email signup', () => {
  it('requires provider-confirmed addresses before creating new Google and Apple identities', async () => {
    const c = { env: mock(db) } as unknown as Parameters<typeof userService.processAppleAccount>[0]
    const google = { id: 'google-id', firstName: 'Sam', lastName: 'Page', email, emailVerified: false }
    const apple = { id: 'apple-id', email }
    await expect(userService.processGoogleAccount(c, google, 'en')).rejects.toThrow('verified email')
    await expect(userService.processAppleAccount(c, apple, 'en')).rejects.toThrow('verified email')
    expect(user()).toBeUndefined()
    await userService.processGoogleAccount(c, { ...google, emailVerified: true }, 'en')
    await userService.processAppleAccount(c, { ...apple, emailVerified: true }, 'en')
    expect(db.prepare('SELECT count(*) AS n FROM "user" WHERE emailVerified=1 AND email=?').get(email)).toEqual({ n: 2 })
  })

  it('sends one branded email without creating a user, storing credentials or issuing an OAuth code', async () => {
    db.exec(schema) // Redeployments must preserve the attribute definitions.
    const { message, form } = await begin()
    expect(mail).toHaveBeenCalledOnce()
    expect(message).toMatchObject({
      from: { name: 'phooey!', email: 'hi@example.test' },
      to: [email],
      subject: 'Your phooey! finance verification code',
    })
    expect(message.html).toContain('Confirm your email')
    expect(message.html).toContain('Welcome!')
    expect(message.html).toContain(email)
    expect(message.html).toContain('expires in 5 minutes')
    expect(message.text).toContain(form.mfaCode)
    expect(message.attachments).toHaveLength(1)
    const [wordmark] = message.attachments!
    expect(wordmark.type).toBe('image/png')
    expect(wordmark.disposition).toBe('inline')
    expect(wordmark.contentId).toMatch(/^[a-f0-9-]+@example\.test$/)
    expect(wordmark.content).toBeInstanceOf(Uint8Array)
    expect(Array.from((wordmark.content as Uint8Array).slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    expect(message.html).toContain(`<img src="cid:${wordmark.contentId}"`)
    expect(message.html).toContain('alt="phooey! finance"')
    expect(message.html).not.toMatch(/melody|powered by|\bMFA\b/i)

    expect(user()).toBeUndefined()
    const row = db.prepare('SELECT * FROM finance_signup').get() as Record<string, unknown>
    for (const value of [email, form.challenge, form.mfaCode, password]) expect(Object.values(row)).not.toContain(value)
    expect((await exchange(form.challenge)).ok).toBe(false)
    expect((await post(IdentityRoute.AuthorizePassword, { ...base, email, password })).ok).toBe(false)
    expect((await signup({ ...profile, password, emailVerified: true })).ok).toBe(false)
    expect(await (await verify({ ...form, mfaCode: wrongCode(form.mfaCode) })).text()).toBe(RequestError.WrongCode)
    expect(user()).toBeUndefined()
  })

  it('routes Budget password users without sending signup mail or authorizing a session', async () => {
    const { form } = await begin('continue')
    expect((await signup(await verifiedForm(form))).ok).toBe(true)
    mail.mockClear()
    for (let i = 0; i < 9; i++) {
      const result = await signup({ action: 'continue' })
      expect(result.headers.get('Cache-Control')).toBe('no-store')
      expect(await result.json()).toEqual({ signIn: true })
    }
    expect((await signup({ action: 'continue' })).status).toBe(429)
    expect(mail).not.toHaveBeenCalled()
    expect(db.prepare('SELECT count(*) AS n FROM finance_signup WHERE proof IS NULL').get()).toEqual({ n: 9 })
  })

  it('creates one verified account after confirmation, returns both names and allows normal sign-in', async () => {
    const { form } = await begin()
    const valid = {
      ...await verifiedForm(form), displayName: ' Aïcha Lane ', businessName: ' Lemon & Lime ',
      attributes: { '1': 'spoofed name', '2': 'spoofed business' },
    }
    const results = await Promise.all([signup(valid), signup(valid)])
    expect(results.filter(r => r.ok)).toHaveLength(1)
    expect(await results.find(r => !r.ok)!.text()).toBe(RequestError.WrongCode)
    const authorized = await results.find(r => r.ok)!.json() as { code: string; nextPage?: string }
    expect(authorized.nextPage).toBeUndefined()
    expect(user()).toEqual({ emailVerified: 1 })
    const token = await exchange(authorized.code)
    expect(token.status).toBe(200)
    const tokens = await token.json() as { access_token: string }
    const info = await app.request(OauthRoute.Userinfo, {
      headers: { Authorization: 'Bearer ' + tokens.access_token },
    }, { ...mock(db), PHOOEY_EMAIL: { send: mail }, PHOOEY_SENDER_ADDRESS: 'hi@example.test' })
    expect(info.status).toBe(200)
    expect(await info.json()).toMatchObject({ email, emailVerified: true, attributes: profile })
    const again = await post(IdentityRoute.AuthorizePassword, { ...base, email, password })
    expect(again.status).toBe(200)
    expect((await again.json() as { nextPage?: string }).nextPage).toBeUndefined()
    const existing = await begin()
    expect(await (await verify(existing.form)).json()).toEqual({ signIn: true })
    expect(mail).toHaveBeenCalledTimes(2)
  })

  it.each([undefined, null, '', '   '])('registers with only a personal name when business name is %j', async businessName => {
    db.exec("UPDATE user_attribute SET requiredInSignUpForm=1 WHERE name='businessName'")
    db.exec(schema)
    expect(db.prepare('SELECT name FROM user_attribute WHERE requiredInSignUpForm=1').all()).toEqual([{ name: 'displayName' }])
    const { form } = await begin()
    expect((await signup({ ...await verifiedForm(form), businessName })).status).toBe(200)
    expect(user()).toEqual({ emailVerified: 1 })
    expect(db.prepare('SELECT value FROM user_attribute_value').all()).toEqual([{ value: profile.displayName }])
  })

  it('rejects invalid names and weak passwords without consuming the code', async () => {
    const form = await verifiedForm((await begin()).form)
    for (const invalid of [
      { displayName: undefined }, { displayName: '   ' }, { displayName: 'a'.repeat(81) },
      { businessName: 'a'.repeat(161) }, { businessName: 'two\nlines' },
      { displayName: 'bad\u007Fname' }, { businessName: 42 }, { password: 'weak' },
      { password: 'É'.repeat(35) + 'aA1!' },
    ]) {
      expect((await signup({ ...form, ...invalid })).ok).toBe(false)
      expect(user()).toBeUndefined()
    }
    const longest = { displayName: 'a'.repeat(80), businessName: 'b'.repeat(160), password: 'É'.repeat(34) + 'aA1!' }
    expect((await signup({ ...form, ...longest })).ok).toBe(true)
  })

  it('binds the code to the address, OAuth state and PKCE challenge, and expires it after five minutes', async () => {
    const { form } = await begin()
    for (const changed of [
      { email: 'another@example.test' }, { state: 'another' }, { codeChallenge: 'another' },
      { challenge: crypto.randomUUID() }, { mfaCode: '1' }, { action: 'create' },
    ]) {
      expect(await (await signup({ ...form, action: 'verify', ...changed })).text()).toBe(RequestError.WrongCode)
    }
    db.exec('UPDATE finance_signup SET sent=unixepoch()-300')
    expect(await (await verify(form)).text()).toBe(RequestError.WrongCode)
    expect(user()).toBeUndefined()
  })

  it('requires an unexpired ticket for this exact signup and rejects replay, substitution and resend', async () => {
    const { form } = await begin()
    expect((await signup(form)).ok).toBe(false)
    const valid = await verifiedForm(form)
    expect((await verify(form)).ok).toBe(false)
    for (const change of [{ email: 'other@example.test' }, { state: 'other' }, { codeChallenge: 'other' }, { ticket: form.challenge }]) {
      expect((await signup({ ...valid, ...change })).ok).toBe(false)
    }
    const newer = await verifiedForm((await begin()).form)
    expect((await signup(valid)).ok).toBe(false)
    db.exec('UPDATE finance_signup SET sent=unixepoch()-601')
    expect((await signup(newer)).ok).toBe(false)
    expect(user()).toBeUndefined()
  })

  it('invalidates a superseded challenge and caps guesses across concurrent requests', async () => {
    const first = await begin()
    const second = await begin()
    expect(await (await verify(first.form)).text()).toBe(RequestError.WrongCode)
    const invalid = { ...second.form, mfaCode: wrongCode(second.form.mfaCode) }
    const failed = await Promise.all(Array.from({ length: 8 }, () => verify(invalid)))
    expect(failed.every(r => !r.ok)).toBe(true)
    expect(db.prepare('SELECT max(attempts) AS attempts FROM finance_signup').get()).toEqual({ attempts: 5 })
    expect(await (await verify(second.form)).text()).toBe(RequestError.WrongCode)
    expect(user()).toBeUndefined()
  })

  it('rejects invalid addresses and redirects, and preserves an earlier code after a failed resend', async () => {
    expect((await send({ email: 'invalid' })).ok).toBe(false)
    expect((await send({ redirectUri: 'https://invalid.example/' })).ok).toBe(false)
    expect(mail).not.toHaveBeenCalled()
    const { form } = await begin()
    mail.mockRejectedValueOnce(new Error('Unavailable'))
    const failed = await send()
    expect(failed.status).toBe(503)
    expect(await failed.json()).toEqual({ error: 'unavailable' })
    expect(user()).toBeUndefined()
    expect((await signup(await verifiedForm(form))).ok).toBe(true)
  })

  it('limits sends independently by address and by IP and prunes expired records', async () => {
    const ip = vi.spyOn(requestUtil, 'getRequestIP')
    for (let i = 0; i < 10; i++) {
      ip.mockReturnValue('192.0.2.' + i)
      expect((await send()).ok).toBe(true)
    }
    ip.mockReturnValue('192.0.2.100')
    expect(await (await send()).text()).toBe(RequestError.EmailMfaLocked)
    for (let i = 0; i < 30; i++) expect((await send({ email: i + '@example.test' })).ok).toBe(true)
    expect(await (await send({ email: 'other@example.test' })).text()).toBe(RequestError.EmailMfaLocked)
    expect(mail).toHaveBeenCalledTimes(40)
    db.exec('UPDATE finance_signup SET sent=unixepoch()-1800')
    expect((await send()).ok).toBe(true)
    expect(db.prepare('SELECT count(*) AS n FROM finance_signup').get()).toEqual({ n: 1 })
  })

  it('resumes verification for legacy unverified accounts', async () => {
    insertUsers(db, false)
    const retry = await post(IdentityRoute.AuthorizePassword, { ...base, email: 'test@email.com', password })
    expect(retry.status).toBe(200)
    const pending = await retry.json() as { nextPage: string; code: string }
    expect(pending.nextPage).toBe(routeConfig.View.EmailMfa)
    const params = { code: pending.code, locale: 'en' }
    expect((await post(IdentityRoute.SendEmailMfa, params)).ok).toBe(true)
    const mfaCode = await mockedKV.get(`${adapterConfig.BaseKVKey.EmailMfaCode}-${pending.code}`)
    expect((await post(IdentityRoute.ProcessEmailMfa, { ...params, mfaCode })).ok).toBe(true)
    expect(db.prepare('SELECT emailVerified FROM "user" WHERE email=?').get('test@email.com')).toEqual({ emailVerified: 1 })
  })

  it('personalizes returning sign-ins, escapes names and preserves leading zeros', () => {
    const html = EmailMfaTemplate({
      branding: { emailLogoUrl: '' },
      locale: 'fr',
      email: 'returning@example.test',
      emailVerified: true,
      firstName: '  Aïcha <test>  ',
      mfaCode: '012345',
    }).toString()
    expect(html).toContain('lang="fr"')
    expect(html).toContain('Votre code de connexion')
    expect(html).toContain('Bonjour Aïcha &lt;test&gt; !')
    expect(html).toContain('>012345<')
    expect(html).not.toContain('inscription')
  })
})
