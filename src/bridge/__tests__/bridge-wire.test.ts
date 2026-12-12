import { createServer, type Server } from 'node:http'

import { afterEach, expect, it } from 'vitest'

import { BridgeConfigSchema } from '../config.js'
import { createBridge } from '../create-bridge.js'

const servers: Server[] = []

async function listen(server: Server): Promise<string> {
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected TCP address')
    return `http://127.0.0.1:${address.port}`
}

afterEach(async () => {
    delete process.env.RAPID_API_URL
    delete process.env.TEST_BRIDGE_KEY
    await Promise.all(servers.splice(0).map((server) =>
        new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
    ))
})

it('registers an output contract and completes a private invocation over the wire', async () => {
    const upstreamUrl = await listen(createServer((request, response) => {
        expect(request.url).toBe('/loans/L-123')
        expect(request.headers['x-api-key']).toBe('local-test-secret')
        response.writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify({ loanNumber: 'L-123', status: 'active', internalNote: 'hidden' }))
    }))
    let registeredOutputSchema: unknown
    let registeredPostRetryable: unknown
    let resultPayload: unknown
    let resolveResult: () => void = () => undefined
    const resultReceived = new Promise<void>((resolve) => { resolveResult = resolve })
    let delivered = false
    const runnerUrl = await listen(createServer(async (request, response) => {
        const chunks: Uint8Array[] = []
        for await (const chunk of request) chunks.push(chunk)
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null
        response.setHeader('content-type', 'application/json')
        if (request.url === '/v1/connect/register') {
            expect(body.immutableContracts).toBe(true)
            registeredOutputSchema = body.functions[0].outputSchema
            registeredPostRetryable = body.functions[1].isRetryable
            response.end(JSON.stringify({ success: true }))
        } else if (request.url?.startsWith('/v1/connect/poll')) {
            const invocations = delivered ? [] : [{
                id: 'inv-1',
                functionName: 'getLoan',
                args: { loanNumber: 'L-123' },
                context: {
                    id: 'inv-1',
                    environment: 'sandbox',
                    runId: 'run-1',
                    procedureId: 'procedure-1',
                    procedureVersion: '1',
                },
            }]
            delivered = true
            response.end(JSON.stringify({ invocations, queueDepth: 0 }))
        } else if (request.url === '/v1/connect/result') {
            resultPayload = body
            response.end(JSON.stringify({ success: true }))
            resolveResult()
        } else {
            response.writeHead(404).end()
        }
    }))
    process.env.RAPID_API_URL = runnerUrl
    process.env.TEST_BRIDGE_KEY = 'local-test-secret'
    const config = BridgeConfigSchema.parse({
        baseUrl: upstreamUrl,
        auth: { header: 'x-api-key', valueEnv: 'TEST_BRIDGE_KEY' },
        operations: [{
            name: 'getLoan',
            description: 'Read a loan',
            path: '/loans/{loanNumber}',
            inputs: { loanNumber: 'string' },
            responseFields: { loanNumber: 'string', status: 'string' },
        }, {
            name: 'updateLoan', description: 'Update a fictional loan',
            method: 'POST', effect: 'write', path: '/loans/{loanNumber}',
            inputs: { loanNumber: 'string', status: 'string' },
            body: { status: 'status' },
            responseFields: { loanNumber: 'string', status: 'string' },
        }],
    })
    const bridge = createBridge(config, 'run_sandbox_test')
    expect(bridge.isReady).toBe(false)
    try {
        await bridge.start()
        await Promise.race([
            resultReceived,
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Result not received')), 5_000)),
        ])
        expect(registeredOutputSchema).toMatchObject({ type: 'object' })
        expect(registeredPostRetryable).toBe(false)
        expect(bridge.isReady).toBe(true)
        expect(resultPayload).toEqual({
            invocationId: 'inv-1',
            success: true,
            data: { loanNumber: 'L-123', status: 'active' },
        })
    } finally {
        await bridge.stop()
        expect(bridge.isReady).toBe(false)
    }
})
