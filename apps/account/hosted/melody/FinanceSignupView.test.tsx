import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/dom'
import { flushSync, render } from 'hono/jsx/dom'
import { messageConfig, typeConfig } from 'configs'
import { View } from 'pages/hooks'
import SignUp from './SignUp'

const email = 'sam@example.test'
function setup(state = 'example', locale: typeConfig.Locale = 'en') {
  window.history.replaceState({}, '', '/identity/v1/view/authorize?step=sign_up&state=' + state + '&code_challenge=pkce')
  const root = document.getElementById('root')!
  const onSwitchView = vi.fn()
  render(<SignUp locale={locale} onSwitchView={onSwitchView} />, root)
  const input = (name: string) => root.querySelector<HTMLInputElement>(`[name="${name}"]`)!
  const type = (name: string, value: string) => flushSync(() => fireEvent.input(input(name), { target: { value } }))
  const submit = () => fireEvent.click(root.querySelector('button[type=submit]')!)
  const click = (title: string) => flushSync(() => fireEvent.click(
    Array.from(root.querySelectorAll('button')).find(b => b.textContent?.includes(title))!,
  ))
  const request = (index: number) => JSON.parse(String(vi.mocked(fetch).mock.calls[index][1]?.body))
  const send = async (address = email) => {
    type('email', address)
    submit()
    await waitFor(() => expect(input('mfaCode')).not.toBeNull())
  }
  const verify = async () => {
    type('mfaCode', '012345')
    submit()
    await waitFor(() => expect(input('password')).not.toBeNull())
  }
  return { root, onSwitchView, input, type, submit, click, request, send, verify }
}

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>'
  vi.stubGlobal('__initialProps', { termsLink: '/terms', privacyPolicyLink: '/privacy' })
  vi.stubGlobal('fetch', vi.fn(async (_, init) => {
    const { action } = JSON.parse(init.body)
    return Response.json(action === 'send' ? { challenge: 'first' }
      : action === 'verify' ? { ticket: 'verified' } : { nextPage: View.Consent })
  }))
})
afterEach(() => {
  render(<div />, document.getElementById('root')!)
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

describe('Finance signup form', () => {
  it.each([
    { prefix: 'bundle.', offer: true, split: false, mfa: true },
    { prefix: 'bundle-split.', offer: true, split: true, mfa: true },
    { prefix: 'budget-invite.', offer: false, split: false, mfa: false },
    { prefix: 'mobile-email.', offer: false, split: false, mfa: true },
    { prefix: '', offer: false, split: false, mfa: true },
  ])('shows only the available signup options for $prefix', async ({ prefix, offer, split, mfa }) => {
    const { root, input, type, submit, request, send, verify, onSwitchView } = setup(prefix + 'x'.repeat(43))
    expect(root.textContent?.includes('Budget, Finance and Invoicer free for 30 days')).toBe(offer)
    expect(input('budgetSeparate')).toBeNull()
    await send()
    await verify()
    if (split) expect(input('budgetSeparate').checked).toBe(false)
    else expect(input('budgetSeparate')).toBeNull()
    if (mfa) expect(input('setupMfa').checked).toBe(false)
    else expect(input('setupMfa')).toBeNull()
    expect(input('budgetEmail')).toBeNull()
    type('displayName', 'Sam Lee')
    type('password', 'Password1!')
    type('confirmPassword', 'Password1!')
    submit()
    await waitFor(() => expect(onSwitchView).toHaveBeenCalledWith(View.Consent))
    for (const i of [0, 1, 2]) {
      expect(request(i)).not.toHaveProperty('budgetEmail')
      expect(request(i)).not.toHaveProperty('setupMfa')
      if (i === 2 && split) expect(request(i).budgetSeparate).toBe(false)
      else expect(request(i)).not.toHaveProperty('budgetSeparate')
    }
  })

  it('explains the offer and separate email option in French', async () => {
    const { root, send, verify } = setup('bundle-split.' + 'x'.repeat(43), 'fr')
    expect(root.textContent).toContain('30 jours d’essai gratuit')
    await send()
    await verify()
    expect(root.textContent).toContain('Utiliser une autre adresse pour Budget')
  })

  it('requires a distinct Budget email only when selected and submits it once with the profile', async () => {
    const { root, input, type, submit, request, send, verify, onSwitchView } = setup('bundle-split.' + 'x'.repeat(43))
    await send()
    await verify()
    type('displayName', 'Sam Lee')
    type('password', 'Password1!')
    type('confirmPassword', 'Password1!')
    flushSync(() => fireEvent.click(input('budgetSeparate')))
    expect(input('budgetEmail').getAttribute('aria-required')).toBe('true')
    for (const value of ['', 'incorrect', 'test@example', ' SAM@example.test ']) {
      type('budgetEmail', value)
      submit()
      await waitFor(() => expect(input('budgetEmail').getAttribute('aria-invalid')).toBe('true'))
      expect(document.activeElement).toBe(input('budgetEmail'))
      expect(fetch).toHaveBeenCalledTimes(2)
    }
    expect(root.querySelector('#error-budgetEmail')?.textContent).toContain('different email')
    type('budgetEmail', ' personal@example.test ')
    flushSync(() => fireEvent.click(input('setupMfa')))
    let finish!: (response: Response) => void
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    submit()
    await waitFor(() => expect(input('budgetEmail').disabled).toBe(true))
    expect(input('budgetSeparate').disabled).toBe(true)
    expect(request(2)).toMatchObject({ email, budgetSeparate: true, budgetEmail: 'personal@example.test', setupMfa: true })
    finish(Response.json({ nextPage: View.Consent }))
    await waitFor(() => expect(onSwitchView).toHaveBeenCalledWith(View.Consent))
  })

  it('clears the optional address on deselection and when changing the main email', async () => {
    const { input, type, click, send, verify } = setup('bundle-split.' + 'x'.repeat(43))
    await send()
    await verify()
    const toggle = () => flushSync(() => fireEvent.click(input('budgetSeparate')))
    toggle()
    type('budgetEmail', 'personal@example.test')
    toggle()
    expect(input('budgetEmail')).toBeNull()
    toggle()
    expect(input('budgetEmail').value).toBe('')
    type('budgetEmail', 'personal@example.test')
    click('Change email')
    await send('other@example.test')
    await verify()
    expect(input('budgetSeparate').checked).toBe(false)
    expect(input('budgetEmail')).toBeNull()
  })

  it('asks only for email before sending and directs a typo back to the field', async () => {
    const { root, onSwitchView, input, type, submit, click } = setup()
    expect(root.querySelectorAll('input')).toHaveLength(1)
    expect(input('email').autocomplete).toBe('email')
    expect(root.querySelector('[aria-current="step"]')?.textContent).toContain('Step 1 of 2')
    type('email', 'not-an-email')
    submit()
    await waitFor(() => expect(input('email').getAttribute('aria-invalid')).toBe('true'))
    expect(document.activeElement).toBe(input('email'))
    click('Sign in')
    expect(onSwitchView).toHaveBeenCalledWith(View.SignIn)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('sends, verifies, and creates only once with a ticket and the required profile', async () => {
    const { root, input, type, submit, request, verify, onSwitchView } = setup()
    type('email', email)
    submit()
    submit()
    await waitFor(() => expect(input('mfaCode')).not.toBeNull())
    expect(fetch).toHaveBeenCalledOnce()
    expect(request(0)).toMatchObject({ action: 'send', email, state: 'example', codeChallenge: 'pkce' })
    expect(input('mfaCode').autocomplete).toBe('one-time-code')
    expect(input('password')).toBeNull()
    expect(input('confirmPassword')).toBeNull()
    expect(input('displayName')).toBeNull()
    await verify()
    expect(request(1)).toMatchObject({ action: 'verify', challenge: 'first', mfaCode: '012345' })
    for (const index of [0, 1]) {
      for (const key of ['password', 'displayName', 'setupMfa']) expect(request(index)).not.toHaveProperty(key)
    }
    expect(root.querySelector('[aria-current="step"]')?.textContent).toContain('Step 2 of 2')
    expect(input('mfaCode')).toBeNull()
    expect(input('email').readOnly).toBe(true)
    expect(input('email').autocomplete).toBe('username')
    expect(input('email').value).toBe(email)
    expect(input('password').autocomplete).toBe('new-password')
    expect(input('confirmPassword').autocomplete).toBe('new-password')
    expect(input('confirmPassword').type).toBe('password')
    expect(root.querySelectorAll('a')).toHaveLength(2)
    expect(input('setupMfa').checked).toBe(false)
    type('displayName', ' ')
    type('password', 'weak')
    submit()
    await waitFor(() => expect(input('password').getAttribute('aria-invalid')).toBe('true'))
    expect(input('displayName').getAttribute('aria-invalid')).toBe('true')
    type('displayName', ' Sam Lee ')
    expect(input('businessName').autocomplete).toBe('organization')
    type('businessName', ' Studio & Co ')
    type('password', 'Password1!')
    type('confirmPassword', 'Password1!')
    flushSync(() => fireEvent.click(input('setupMfa')))
    submit()
    submit()
    await waitFor(() => expect(onSwitchView).toHaveBeenCalledWith(View.Consent))
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(request(2)).toMatchObject({ ticket: 'verified', displayName: 'Sam Lee', businessName: 'Studio & Co', password: 'Password1!', setupMfa: true })
    expect(request(2)).not.toHaveProperty('mfaCode')
    expect(request(2)).not.toHaveProperty('confirmPassword')
  })

  it('focuses a missing or mismatched confirmation and rechecks edits to either password', async () => {
    const { input, type, submit, send, verify } = setup()
    await send()
    await verify()
    type('displayName', 'Sam')
    type('password', 'Password1!')
    submit()
    await waitFor(() => expect(input('confirmPassword').getAttribute('aria-invalid')).toBe('true'))
    expect(document.activeElement).toBe(input('confirmPassword'))
    type('confirmPassword', 'Password1! ')
    submit()
    expect(input('confirmPassword').getAttribute('aria-invalid')).toBe('true')
    type('confirmPassword', 'Password1!')
    expect(input('confirmPassword').getAttribute('aria-invalid')).toBe('false')
    type('password', 'Password2!')
    submit()
    expect(input('confirmPassword').getAttribute('aria-invalid')).toBe('true')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps a wrong code on step one and allows resend and a new address after verification', async () => {
    const { root, input, type, submit, click, request, send, verify } = setup()
    await send()
    type('mfaCode', '12')
    submit()
    expect(fetch).toHaveBeenCalledOnce()
    vi.mocked(fetch).mockResolvedValueOnce(new Response(messageConfig.RequestError.WrongCode, { status: 403 }))
    type('mfaCode', '001234')
    submit()
    await waitFor(() => expect(input('mfaCode').value).toBe(''))
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('latest')
    expect(input('password')).toBeNull()
    click('Resend code')
    await waitFor(() => expect(root.textContent).toContain('new code'))
    expect(request(2)).toEqual(request(0))
    await verify()
    type('password', 'Password1!')
    type('confirmPassword', 'Password1!')
    click('Change email')
    expect(input('email').value).toBe(email)
    expect(input('password')).toBeNull()
    await send('other@example.test')
    expect(request(4)).toMatchObject({ email: 'other@example.test', action: 'send' })
    await verify()
    expect(input('password').value).toBe('')
    expect(input('confirmPassword').value).toBe('')
  })

  it('ignores a late verification after Change email', async () => {
    const { input, type, submit, click, send, onSwitchView } = setup()
    await send()
    let finish!: (response: Response) => void
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    type('mfaCode', '123456')
    submit()
    click('Change email')
    type('email', 'other@example.test')
    finish(Response.json({ ticket: 'stale' }))
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(input('email').value).toBe('other@example.test')
    expect(input('password')).toBeNull()
    expect(onSwitchView).not.toHaveBeenCalled()
  })

  it('recovers from a delivery failure and offers a fresh start on expiry', async () => {
    const { root, type, submit, send } = setup()
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError())
    type('email', email)
    submit()
    await waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain('send'))
    await send()
    vi.mocked(fetch).mockResolvedValueOnce(new Response('', { status: 410 }))
    type('mfaCode', '654321')
    submit()
    await waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain('expired'))
    expect(root.querySelector('a')?.getAttribute('href')).toBe('/cloud/signup')
    expect(root.querySelector('input')).toBeNull()
  })
})
