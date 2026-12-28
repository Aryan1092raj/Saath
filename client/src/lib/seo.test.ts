import '../test/failOnConsole'
import { describe, expect, it } from 'vitest'
import indexHtml from '../../index.html?raw'
import manifestText from '../../public/manifest.webmanifest?raw'
import robots from '../../public/robots.txt?raw'
import webPy from '../../../backend/app/web.py?raw'
import viteConfig from '../../vite.config.ts?raw'
import { FAQ } from '../screens/faqData'
import { answerHtml, appJsonLd, cleanSiteUrl, faqJsonLd, jsonLdScript, sitemapXml } from './seo'
import { CLIENT_PATHS, PAGES, PUBLIC_PATHS, isKnownPath, pageFromLocation, screenFromPath } from './routes'

const publicFiles = Object.keys(import.meta.glob('../../public/*', { query: '?url', import: 'default' })).map((k) =>
  k.replace('../../public/', ''),
)

describe('FAQPage JSON-LD', () => {
  it('has every FAQ question, in order, with its answer', () => {
    const ld = faqJsonLd(FAQ)
    const questions = FAQ.flatMap((s) => s.items)
    expect(ld['@type']).toBe('FAQPage')
    expect(ld.mainEntity.map((q) => q.name)).toEqual(questions.map((q) => q.q))
    ld.mainEntity.forEach((q, i) => expect(q.acceptedAnswer.text).toBe(answerHtml(questions[i].a)))
  })

  it('is what the build puts in index.html', () => {
    expect(indexHtml).toMatch(/<!-- saath:jsonld/)
    expect(viteConfig).toContain('faqJsonLd(FAQ)')
    expect(viteConfig).toContain('appJsonLd(siteUrl)')
  })

  it('escapes HTML in answers and "<" in the script', () => {
    expect(answerHtml(['a < b & c', ['x>y']])).toBe('<p>a &lt; b &amp; c</p><ul><li>x&gt;y</li></ul>')
    expect(jsonLdScript({ t: '</script><b>' })).not.toContain('<')
  })
})

describe('SoftwareApplication JSON-LD', () => {
  it('describes a free web app for calls', () => {
    const ld = appJsonLd()
    expect(ld).toMatchObject({
      '@type': 'SoftwareApplication',
      name: 'Saath',
      applicationCategory: 'CommunicationApplication',
      operatingSystem: 'Web',
      offers: { price: '0' },
    })
    expect(ld).not.toHaveProperty('url')
    expect(appJsonLd('https://s.example')).toMatchObject({ url: 'https://s.example/', image: 'https://s.example/og-image.png' })
  })
})

describe('index.html', () => {
  it('has the preview, icon and manifest tags', () => {
    for (const tag of [
      '<html lang="en">',
      'name="description"',
      'property="og:title"',
      'property="og:description"',
      'property="og:type" content="website"',
      'property="og:image" content="/og-image.png"',
      'name="twitter:card" content="summary_large_image"',
      'name="theme-color"',
      'rel="apple-touch-icon" href="/apple-touch-icon.png"',
      'rel="manifest" href="/manifest.webmanifest"',
    ])
      expect(indexHtml).toContain(tag)
  })

  it('only links to files that exist in public/', () => {
    const linked = [...indexHtml.matchAll(/(?:href|content)="\/([\w.-]+\.(?:png|svg|ico|webmanifest))"/g)].map((m) => m[1])
    expect(linked.length).toBeGreaterThan(3)
    for (const f of linked) expect(publicFiles).toContain(f)
  })
})

describe('manifest', () => {
  it('names the app, uses the Ember colours and points at icons that exist', () => {
    const m = JSON.parse(manifestText)
    expect(m).toMatchObject({ short_name: 'Saath', display: 'standalone', start_url: '/', theme_color: '#FBF1E8', background_color: '#FBF1E8' })
    const sizes = m.icons.map((i: { sizes: string }) => i.sizes)
    expect(sizes).toContain('192x192')
    expect(sizes).toContain('512x512')
    expect(m.icons.some((i: { purpose?: string }) => i.purpose === 'maskable')).toBe(true)
    for (const i of m.icons) expect(publicFiles).toContain(i.src.replace(/^\//, ''))
  })
})

describe('routes, robots and sitemap', () => {
  it('lists the public pages in the sitemap', () => {
    const xml = sitemapXml('https://s.example', PUBLIC_PATHS)
    expect(PUBLIC_PATHS).toEqual(['/', '/guide', '/faq', '/privacy', '/terms', '/sarvam'])
    for (const p of PUBLIC_PATHS) expect(xml).toContain(`<loc>https://s.example${p}</loc>`)
  })

  it('lets crawlers see the public pages and keeps them out of calls and the API', () => {
    for (const p of PAGES) expect(robots).toContain(`Allow: /${p}`)
    expect(robots).toContain('Disallow: /api/')
    expect(robots).toContain('Disallow: /ws/')
  })

  it('matches the pages the server answers with the app', () => {
    const block = webPy.match(/CLIENT_PAGES = frozenset\(\{([\s\S]*?)\}\)/)![1]
    const listed = [...block.matchAll(/"([^"]*)"/g)].map((m) => m[1]).sort()
    expect(listed).toEqual(CLIENT_PATHS.slice().sort())
  })

  it('reads pages from the hash first, then the path', () => {
    expect(pageFromLocation({ hash: '#faq', pathname: '/privacy' })).toBe('faq')
    expect(pageFromLocation({ hash: '', pathname: '/privacy' })).toBe('privacy')
    expect(pageFromLocation({ hash: '', pathname: '/terms/' })).toBe('terms')
    expect(pageFromLocation({ hash: '#nope', pathname: '/' })).toBeNull()
    expect(isKnownPath('/')).toBe(true)
    expect(isKnownPath('/index.html')).toBe(true)
    expect(isKnownPath('/faq')).toBe(true)
    expect(isKnownPath('/nope')).toBe(false)
    expect(isKnownPath('/faq/more')).toBe(false)
    expect(screenFromPath('/planned-calls')).toBe('schedules')
    expect(isKnownPath('/planned-calls')).toBe(true)
  })

  it('takes a site address with or without a slash, and ignores junk', () => {
    expect(cleanSiteUrl('https://s.example/')).toBe('https://s.example')
    expect(cleanSiteUrl(' https://s.example ')).toBe('https://s.example')
    expect(cleanSiteUrl('')).toBeUndefined()
    expect(cleanSiteUrl(undefined)).toBeUndefined()
    expect(cleanSiteUrl('saath.example')).toBeUndefined()
  })
})
