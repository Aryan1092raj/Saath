/**
 * Search and link-preview data, built from the app's own content so it can't drift:
 * the FAQPage JSON-LD comes from screens/faqData.ts, the sitemap from PUBLIC_PATHS in
 * lib/routes.ts. vite.config.ts puts both into the build (see the saathSeo plugin there).
 * No imports here: the Vite config loads this file in Node.
 */
import type { FaqBlock, FaqSection } from '../screens/faqData'

export const SITE_NAME = 'Saath'
export const SITE_DESCRIPTION = 'Talk to your family in their language, in your own voice. Live translated family calls in 11 languages.'

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** One FAQ answer as the small HTML Google accepts in an Answer: paragraphs and lists. */
export function answerHtml(blocks: FaqBlock[]): string {
  return blocks
    .map((b) => (typeof b === 'string' ? `<p>${escapeHtml(b)}</p>` : `<ul>${b.map((li) => `<li>${escapeHtml(li)}</li>`).join('')}</ul>`))
    .join('')
}

export function faqJsonLd(faq: FaqSection[]) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faq.flatMap((s) =>
      s.items.map((it) => ({
        '@type': 'Question',
        name: it.q,
        acceptedAnswer: { '@type': 'Answer', text: answerHtml(it.a) },
      })),
    ),
  }
}

export function appJsonLd(siteUrl?: string) {
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: SITE_NAME,
    alternateName: 'साथ',
    description: SITE_DESCRIPTION,
    applicationCategory: 'CommunicationApplication',
    operatingSystem: 'Web',
    inLanguage: 'en',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'INR' },
    ...(siteUrl ? { url: `${siteUrl}/`, image: `${siteUrl}/og-image.png` } : {}),
  }
}

/** JSON for a <script type="application/ld+json">: "<" escaped so no text can close the tag. */
export function jsonLdScript(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c')
}

/** "https://saath.example.com/" or "" → "https://saath.example.com" or undefined. */
export function cleanSiteUrl(raw: string | undefined): string | undefined {
  const v = (raw ?? '').trim().replace(/\/+$/, '')
  return /^https?:\/\/[^\s/]+/.test(v) ? v : undefined
}

export function sitemapXml(siteUrl: string, paths: readonly string[], lastmod?: string): string {
  const urls = paths.map(
    (p) => `  <url><loc>${siteUrl}${p}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`,
  )
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`
}

/** Points <link rel="canonical"> at this page's own address (only when the site's address is known). */
export function setCanonical(path: string, siteUrl: string | undefined = cleanSiteUrl(import.meta.env.VITE_SITE_URL)): void {
  if (!siteUrl || typeof document === 'undefined') return
  let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]')
  if (!link) {
    link = document.createElement('link')
    link.rel = 'canonical'
    document.head.appendChild(link)
  }
  link.href = `${siteUrl}${path}`
}
