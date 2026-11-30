import { spawn } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import { fileURLToPath } from 'node:url'

const appDir = fileURLToPath(new URL('..', import.meta.url))
const rootDir = fileURLToPath(new URL('../../..', import.meta.url))
const devScript = fileURLToPath(new URL('./start-dev-server.sh', import.meta.url))

const PREFERRED_PROXY_PORT = Number(process.env.DEV_PROXY_PORT ?? 3000)
const API_PORT = 8080
const UI_DEFAULT_PORT = 3001

let uiPort = UI_DEFAULT_PORT

const serverProcess = spawn('bash', [devScript], {
  cwd: rootDir,
  stdio: ['ignore', 'pipe', 'pipe']
})
serverProcess.stdout.on('data', (chunk) => process.stdout.write(`[api] ${chunk}`))
serverProcess.stderr.on('data', (chunk) => process.stderr.write(`[api] ${chunk}`))

const uiProcess = spawn('pnpm', ['exec', 'coralite', 'dev'], {
  cwd: appDir,
  env: { ...process.env, CORALITE_MODE: 'development' },
  detached: true,
  stdio: ['ignore', 'pipe', 'pipe']
})
uiProcess.stdout.on('data', (chunk) => {
  const text = chunk.toString()
  const match = /localhost:(\d+)/.exec(text)
  if (match && Number(match[1]) !== uiPort) {
    uiPort = Number(match[1])
    console.log(`[dev] ui: http://localhost:${uiPort}`)
  }
  process.stdout.write(`[ui] ${text}`)
})
uiProcess.stderr.on('data', (chunk) => process.stderr.write(`[ui] ${chunk}`))

async function freePort(start, reserved = []) {
  for (let port = start; port < start + 20; port += 1) {
    if (reserved.includes(port)) continue
    const available = await new Promise((resolve) => {
      const probe = net.createServer()
      probe.once('error', () => resolve(false))
      probe.listen(port, '0.0.0.0', () => probe.close(() => resolve(true)))
    })
    if (available) return port
  }
  throw new Error(`no free proxy port near ${start}`)
}

const proxy = http.createServer((request, response) => {
  const isApi = request.url.startsWith('/api/') || request.url.startsWith('/ws/')
    || request.url.startsWith('/health') || request.url.startsWith('/ready')
  const port = isApi ? API_PORT : uiPort
  const upstream = http.request({
    hostname: '127.0.0.1',
    port,
    path: request.url,
    method: request.method,
    headers: { ...request.headers, host: `127.0.0.1:${port}` }
  }, (upstreamResponse) => {
    response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers)
    upstreamResponse.pipe(response)
  })

  upstream.on('error', (error) => {
    response.writeHead(502, { 'content-type': 'text/plain' })
    response.end(`dev proxy error: ${error.message}`)
  })

  request.pipe(upstream)
})

const proxyPort = await freePort(PREFERRED_PROXY_PORT, [3001, API_PORT])
proxy.listen(proxyPort, '0.0.0.0', () => {
  console.log(`\n[dev] app: http://localhost:${proxyPort}`)
  console.log(`[dev] ui:  http://localhost:${uiPort}`)
  console.log(`[dev] api: http://127.0.0.1:${API_PORT}\n`)
})

function shutdown() {
  proxy.close()
  try { process.kill(-uiProcess.pid, 'SIGTERM') } catch {}
  try { serverProcess.kill('SIGTERM') } catch {}
  process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
