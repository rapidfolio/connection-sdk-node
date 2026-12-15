import { createServer, type Server } from 'node:http'

import { afterEach, expect, it, vi } from 'vitest'

import { RapidHttpClient } from '../http-client.js'

const servers: Server[] = []

async function listen(server: Server): Promise<string> {
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected TCP address')
    return `http://127.0.0.1:${address.port}`
}

afterEach(async () => {
    vi.restoreAllMocks()
    await Promise.all(servers.splice(0).map((server) =>
        new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
    ))
})

it('disables redirects for registration, polling, results, and heartbeats', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ success: true, invocations: [] })),
    )
    const client = new RapidHttpClient('https://run.example.com', 'run_sandbox_test', 'test', 'test-worker')

    await client.registerFunctions([])
    await client.poll()
    await client.postResult({ invocationId: 'inv-1', success: true, data: {} })
    await client.heartbeat('inv-1')

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(fetchMock.mock.calls.every(([, init]) => init?.redirect === 'error')).toBe(true)
})

it('does not follow a runner redirect with the connection token', async () => {
    let redirectedRequests = 0
    const target = await listen(createServer((_request, response) => {
        redirectedRequests++
        response.end()
    }))
    const source = await listen(createServer((_request, response) => {
        response.writeHead(302, { location: target }).end()
    }))
    const client = new RapidHttpClient(source, 'run_sandbox_test', 'test', 'test-worker')

    await expect(client.poll()).rejects.toThrow()
    expect(redirectedRequests).toBe(0)
})
