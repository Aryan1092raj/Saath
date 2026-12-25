import { allowConsole } from './failOnConsole'
import { expect, it } from 'vitest'

it('lets an expected message through when allowed', () => {
  allowConsole(/expected noise/)
  console.warn('some expected noise here')
  expect(true).toBe(true)
})
