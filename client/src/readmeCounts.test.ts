import './test/failOnConsole'
import { describe, expect, it } from 'vitest'
import rootReadme from '../../README.md?raw'
import { SARVAM_PRODUCTS } from './screens/WelcomeLanding'

describe('README counts', () => {
  it('match the product list on the landing page', () => {
    const table = rootReadme.split('## Sarvam products used')[1].split('\n## ')[0]
    const rows = table
      .split('\n')
      .filter((l: string) => l.startsWith('| ') && !l.startsWith('| Product') && !l.startsWith('|---'))
    expect(rows).toHaveLength(SARVAM_PRODUCTS.length)
  })
})
