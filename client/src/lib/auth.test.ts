// @vitest-environment jsdom
import '../test/failOnConsole'
import { afterEach, describe, expect, it } from 'vitest'
import { GIS_SRC, loadGoogleIdentity, toUser, type GoogleAccountsId } from './auth'

const script = () => document.querySelector<HTMLScriptElement>(`script[src="${GIS_SRC}"]`)

afterEach(() => {
  script()?.remove()
  delete window.google
})

describe('loadGoogleIdentity', () => {
  it('rejects cleanly when the script fails, and can try again', async () => {
    const first = loadGoogleIdentity()
    expect(script()).not.toBeNull()
    script()!.dispatchEvent(new Event('error'))
    await expect(first).rejects.toThrow("Couldn't load Google sign-in")
    expect(script()).toBeNull()

    const second = loadGoogleIdentity()
    const id = { initialize() {}, renderButton() {} } as unknown as GoogleAccountsId
    window.google = { accounts: { id } }
    script()!.dispatchEvent(new Event('load'))
    await expect(second).resolves.toBe(id)
  })

  it('uses an already loaded script', async () => {
    const id = {} as GoogleAccountsId
    window.google = { accounts: { id } }
    await expect(loadGoogleIdentity()).resolves.toBe(id)
    expect(script()).toBeNull()
  })
})

describe('toUser', () => {
  it('drops the Google-only fields', () => {
    expect(
      toUser({ id: 1, name: 'A', language: 'hi-IN', voice_id: null, email: 'a@b.c', picture: null, needs_language: false }),
    ).toEqual({ id: 1, name: 'A', language: 'hi-IN', voice_id: null })
  })
})
