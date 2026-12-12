import { createServer, type Server } from 'node:http'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { BridgeConfigSchema } from '../config.js'
import { createBridge } from '../create-bridge.js'

let server: Server
let baseUrl: string
let postBody: unknown
let timeoutCalls: number

beforeEach(async () => {
    process.env.TEST_BRIDGE_KEY = 'local-test-secret'
    postBody = undefined
    timeoutCalls = 0
    server = createServer(async (request, response) => {
        if (request.headers['x-api-key'] !== 'local-test-secret') {
            response.writeHead(401).end()
            return
        }
        if (request.url === '/loans/missing') {
            response.writeHead(404).end()
            return
        }
        if (request.url === '/loans/redirect') {
            response.writeHead(302, { location: '/unapproved' }).end()
            return
        }
        if (request.url === '/loans/bad-json') {
            response.writeHead(200, { 'content-type': 'application/json' }).end('{bad')
            return
        }
        if (request.url === '/loans/wrong-type') {
            response.writeHead(200, { 'content-type': 'application/json' })
                .end(JSON.stringify({ loanNumber: 'L-123', status: 12 }))
            return
        }
        if (request.url === '/loans/huge') {
            response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ loanNumber: 'x'.repeat(410_000) }))
            return
        }
        if (request.method === 'POST' && request.url === '/loans/L-123') {
            const chunks: Buffer[] = []
            for await (const chunk of request) chunks.push(Buffer.from(chunk))
            postBody = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            response.writeHead(200, { 'content-type': 'application/json' })
                .end(JSON.stringify({ loanNumber: 'L-123', status: 'closed', secret: 'hidden' }))
            return
        }
        if (request.method === 'POST' && request.url === '/loans/timeout') {
            timeoutCalls += 1
            setTimeout(() => response.writeHead(200, { 'content-type': 'application/json' })
                .end(JSON.stringify({ loanNumber: 'timeout', status: 'closed' })), 1_500)
            return
        }
        response.writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify({ loanNumber: 'L-123', status: 'active', secret: 'never-returned' }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected TCP address')
    baseUrl = `http://127.0.0.1:${address.port}`
})

afterEach(async () => {
    delete process.env.TEST_BRIDGE_KEY
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
})

function localBridge() {
    const config = BridgeConfigSchema.parse({
        baseUrl,
        auth: { header: 'x-api-key', valueEnv: 'TEST_BRIDGE_KEY' },
        operations: [{
            name: 'getLoan',
            description: 'Read one approved loan',
            path: '/loans/{loanNumber}',
            inputs: { loanNumber: 'string' },
            responseFields: { loanNumber: 'string', status: 'string' },
            notFoundIsEmpty: true,
        }],
    })
    return createBridge(config).connectLocal()
}

describe('configured private HTTP bridge', () => {
    it('calls the fixed target and returns only projected fields', async () => {
        await expect(localBridge().invoke('getLoan', { loanNumber: 'L-123' }))
            .resolves.toEqual({ loanNumber: 'L-123', status: 'active' })
    })

    it('treats configured not-found as an empty lookup', async () => {
        await expect(localBridge().invoke('getLoan', { loanNumber: 'missing' }))
            .resolves.toBeNull()
    })

    it('rejects redirects, malformed JSON, and large bodies', async () => {
        const bridge = localBridge()
        await expect(bridge.invoke('getLoan', { loanNumber: 'redirect' }))
            .rejects.toMatchObject({ code: 'REDIRECT_REJECTED' })
        await expect(bridge.invoke('getLoan', { loanNumber: 'bad-json' }))
            .rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
        await expect(bridge.invoke('getLoan', { loanNumber: 'huge' }))
            .rejects.toMatchObject({ code: 'RESULT_TOO_LARGE' })
    })

    it('enforces the declared output type', async () => {
        await expect(localBridge().invoke('getLoan', { loanNumber: 'wrong-type' }))
            .rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    })

    it('rejects path traversal and wrong input types before calling the API', async () => {
        const bridge = localBridge()
        await expect(bridge.invoke('getLoan', { loanNumber: '..' }))
            .rejects.toMatchObject({ code: 'INPUT_INVALID' })
        await expect(bridge.invoke('getLoan', { loanNumber: 123 }))
            .rejects.toThrow()
    })

    it('sends only declared POST body fields to the fixed target', async () => {
        const config = BridgeConfigSchema.parse({
            baseUrl,
            auth: { header: 'x-api-key', valueEnv: 'TEST_BRIDGE_KEY' },
            operations: [{
                name: 'updateLoan', description: 'Update a fictional loan', method: 'POST', effect: 'write',
                path: '/loans/{loanNumber}', inputs: { loanNumber: 'string', status: 'string' },
                body: { status: 'status' }, responseFields: { loanNumber: 'string', status: 'string' },
            }],
        })
        const bridge = createBridge(config).connectLocal()
        await expect(bridge.invoke('updateLoan', { loanNumber: 'L-123', status: 'closed' }))
            .resolves.toEqual({ loanNumber: 'L-123', status: 'closed' })
        expect(postBody).toEqual({ status: 'closed' })
    })

    it('does not repeat a POST after an upstream timeout', async () => {
        const config = BridgeConfigSchema.parse({
            baseUrl,
            auth: { header: 'x-api-key', valueEnv: 'TEST_BRIDGE_KEY' },
            operations: [{ name: 'closeLoan', description: 'Close a fictional loan', method: 'POST',
                effect: 'write', path: '/loans/{loanNumber}', inputs: { loanNumber: 'string' },
                body: {}, responseFields: { loanNumber: 'string', status: 'string' }, timeoutMs: 1_000 }],
        })
        await expect(createBridge(config).connectLocal().invoke('closeLoan', { loanNumber: 'timeout' }))
            .rejects.toMatchObject({ code: 'UPSTREAM_TIMEOUT' })
        expect(timeoutCalls).toBe(1)
    })
})
