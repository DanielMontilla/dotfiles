import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { Readable } from 'node:stream'
import server from './dist/server/server.js'

const HOST = process.env.HOST || '0.0.0.0'
const PORT = Number.parseInt(process.env.PORT || '3000', 10)
const CLIENT_DIR = path.resolve(import.meta.dirname, 'dist', 'client')

const MIME_TYPES = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
}

function tryServeStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false
  if (pathname === '/' || pathname.startsWith('/api/')) return false

  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return false
  }
  if (decoded.includes('\0')) return false

  const filePath = path.resolve(CLIENT_DIR, `.${decoded}`)
  if (!filePath.startsWith(CLIENT_DIR + path.sep)) return false

  let stat
  try {
    stat = fs.statSync(filePath)
  } catch {
    return false
  }
  if (!stat.isFile()) return false

  const ext = path.extname(filePath).toLowerCase()
  const contentType = MIME_TYPES[ext] || 'application/octet-stream'
  const cacheControl = decoded.startsWith('/assets/')
    ? 'public, max-age=31536000, immutable'
    : 'public, max-age=3600'

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': String(stat.size),
    'Cache-Control': cacheControl,
  })
  if (req.method === 'HEAD') {
    res.end()
    return true
  }
  fs.createReadStream(filePath).pipe(res)
  return true
}

const httpServer = http.createServer(async (req, res) => {
  const host = req.headers.host || `${HOST}:${PORT}`
  const url = new URL(req.url || '/', `http://${host}`)

  if (tryServeStatic(req, res, url.pathname)) return

  const abortCtrl = new AbortController()
  res.on('close', () => {
    if (!res.writableEnded) abortCtrl.abort()
  })

  try {
    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue
      if (Array.isArray(v)) {
        for (const item of v) headers.append(k, item)
      } else {
        headers.set(k, v)
      }
    }

    const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
    const init = {
      method: req.method,
      headers,
      signal: abortCtrl.signal,
    }
    if (hasBody) {
      init.body = Readable.toWeb(req)
      init.duplex = 'half'
    }

    const webReq = new Request(url.href, init)
    const webRes = await server.fetch(webReq)

    const outHeaders = {}
    webRes.headers.forEach((value, key) => {
      if (key.toLowerCase() === 'set-cookie') {
        const prev = outHeaders['set-cookie']
        outHeaders['set-cookie'] = prev ? [...prev, value] : [value]
      } else {
        outHeaders[key] = value
      }
    })

    res.writeHead(webRes.status, webRes.statusText, outHeaders)

    if (!webRes.body || req.method === 'HEAD') {
      res.end()
      return
    }

    const nodeStream = Readable.fromWeb(webRes.body)
    nodeStream.on('error', () => {
      if (!res.writableEnded) res.end()
    })
    nodeStream.pipe(res)
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
    }
    if (!res.writableEnded) {
      res.end(err instanceof Error ? err.message : 'Internal Server Error')
    }
  }
})

httpServer.listen(PORT, HOST, () => {
  console.log(`[onion-media] listening on http://${HOST}:${PORT}`)
})
