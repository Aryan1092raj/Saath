// Gives Saath a fixed *.workers.dev address and passes every request, calls included, to ORIGIN.
const OFFLINE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Saath is resting</title><body style="font:18px/1.5 system-ui;max-width:32rem;margin:20vh auto;padding:0 1rem">
<h1>Saath is resting</h1><p>The server is not running right now. Please try again in a few minutes.</p>`

export default {
  async fetch(request, env) {
    const { pathname, search } = new URL(request.url)
    const target = new URL(env.ORIGIN)
    // Set as parts, so a path such as //other.example can't choose another host.
    target.pathname = pathname
    target.search = search
    const init = { redirect: 'manual' }
    // The video keeps one address when it changes, so Cloudflare must ask the server for the current one.
    if (pathname === '/demo.mp4') init.cache = 'no-cache'
    const upstream = new Request(target, new Request(request, init))
    // The per-address limits need the visitor's address, not Cloudflare's.
    upstream.headers.set('x-forwarded-for', request.headers.get('cf-connecting-ip') ?? 'unknown')
    // Proves to the server that this came through here, so it can trust that address.
    upstream.headers.set('x-saath-proxy', env.SAATH_PROXY_SECRET)
    try {
      const response = await fetch(upstream)
      if (response.status !== 530) return response // 530: the tunnel is closed
    } catch (error) {
      console.error('origin unreachable', error)
    }
    if (pathname.startsWith('/api/')) {
      return Response.json({ error: { code: 'offline', message: 'Saath is not running right now. Try again soon.' } }, { status: 503 })
    }
    return new Response(OFFLINE, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
  },
}
