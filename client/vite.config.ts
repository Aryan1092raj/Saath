import { appendFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig } from 'vitest/config'
import { loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { FAQ } from './src/screens/faqData.ts'
import { PUBLIC_PATHS } from './src/lib/routes.ts'
import { appJsonLd, cleanSiteUrl, faqJsonLd, jsonLdScript, sitemapXml } from './src/lib/seo.ts'

const backend = 'http://localhost:8000'

/**
 * Search and link-preview bits that depend on the content or the site's address:
 * - JSON-LD (SoftwareApplication, and a FAQPage built from faqData.ts) in index.html.
 * - With VITE_SITE_URL (e.g. https://saath.example.com): absolute og:image / twitter:image,
 *   og:url, sitemap.xml, and a Sitemap line in robots.txt. The canonical link differs per
 *   page, so the app sets it at run time (setCanonical in src/lib/seo.ts).
 *   Without it the preview image stays relative and no sitemap is written.
 */
function saathSeo(siteUrl: string | undefined): Plugin {
  let outDir = 'dist'
  return {
    name: 'saath-seo',
    configResolved(config) {
      outDir = join(config.root, config.build.outDir)
    },
    transformIndexHtml(html) {
      let out = html
      if (siteUrl) {
        out = out
          .replace(/content="\/og-image\.png"/g, `content="${siteUrl}/og-image.png"`)
          .replace(
            '<meta property="og:type"',
            `<meta property="og:url" content="${siteUrl}/" />\n    <meta property="og:type"`,
          )
      }
      const ld = [appJsonLd(siteUrl), faqJsonLd(FAQ)]
        .map((d) => `<script type="application/ld+json">${jsonLdScript(d)}</script>`)
        .join('\n    ')
      return out.replace(/<!-- saath:jsonld[^>]*-->/, ld)
    },
    generateBundle() {
      if (!siteUrl) {
        this.warn('VITE_SITE_URL is not set: no sitemap.xml, and the link preview image stays relative.')
        return
      }
      this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemapXml(siteUrl, PUBLIC_PATHS, new Date().toISOString().slice(0, 10)) })
    },
    closeBundle() {
      const robots = join(outDir, 'robots.txt')
      if (siteUrl && existsSync(robots)) appendFileSync(robots, `\nSitemap: ${siteUrl}/sitemap.xml\n`)
    },
  }
}

export default defineConfig(({ mode }) => {
  const siteUrl = cleanSiteUrl(loadEnv(mode, process.cwd(), 'VITE_').VITE_SITE_URL)
  return {
    plugins: [react(), saathSeo(siteUrl)],
    server: {
      host: true,
      proxy: {
        '/api': { target: backend, changeOrigin: true },
        '/ws': { target: backend, ws: true, changeOrigin: true },
      },
    },
    preview: {
      proxy: {
        '/api': { target: backend, changeOrigin: true },
        '/ws': { target: backend, ws: true, changeOrigin: true },
      },
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      sourcemap: true,
      // three.js and the 3D scenes load lazily after first paint, in their own chunk.
      chunkSizeWarningLimit: 1000,
    },
    test: {
      environment: 'node',
      include: ['src/**/*.test.{ts,tsx}'],
    },
  }
})
