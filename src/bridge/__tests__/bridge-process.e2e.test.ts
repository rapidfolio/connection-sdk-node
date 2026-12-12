import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, it } from 'vitest'

async function listen(server: Server): Promise<string> {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected TCP address')
    return `http://127.0.0.1:${address.port}`
}

async function close(server: Server): Promise<void> {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
}

async function waitFor(predicate: () => boolean, timeoutMs = 8_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (!predicate()) {
        if (Date.now() > deadline) throw new Error('Timed out waiting for the bridge')
        await new Promise((resolve) => setTimeout(resolve, 25))
    }
}

it('runs the agent process from local OpenAPI through register, poll, API calls, results, and health', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'rapid-bridge-process-'))
    const upstreamCalls: string[] = []
    const results: Record<string, unknown>[] = []
    let releaseRegistration: () => void = () => undefined
    const registrationGate = new Promise<void>((resolve) => { releaseRegistration = resolve })
    let registered: Record<string, unknown> | undefined
    let delivered = false

    const upstream = createServer(async (request, response) => {
        upstreamCalls.push(`${request.method} ${request.url}`)
        if (request.headers['x-api-key'] !== 'test-upstream-key') {
            response.writeHead(401).end()
            return
        }
        if (request.method === 'POST') {
            const chunks: Buffer[] = []
            for await (const chunk of request) chunks.push(Buffer.from(chunk))
            expect(JSON.parse(Buffer.concat(chunks).toString('utf8'))).toEqual({ customerNumber: 'C-1' })
        }
        response.writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify({ loanNumber: 'L-1', status: 'active', secret: 'hidden' }))
    })
    const upstreamUrl = await listen(upstream)
    const runner = createServer(async (request, response) => {
        const chunks: Buffer[] = []
        for await (const chunk of request) chunks.push(Buffer.from(chunk))
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null
        response.setHeader('content-type', 'application/json')
        if (request.url === '/v1/connect/register') {
            registered = body
            await registrationGate
            response.end(JSON.stringify({ success: true }))
        } else if (request.url?.startsWith('/v1/connect/poll')) {
            const invocations = delivered ? [] : [
                { id: 'get-1', functionName: 'getLoan', args: { loanNumber: 'L-1' } },
                { id: 'post-1', functionName: 'searchLoan', args: { customerNumber: 'C-1' } },
            ].map((task) => ({ ...task, context: {
                id: task.id, environment: 'sandbox', runId: 'run-1',
                procedureId: 'proc-1', procedureVersion: '1',
            } }))
            delivered = true
            response.end(JSON.stringify({ invocations, queueDepth: 0 }))
        } else if (request.url === '/v1/connect/result') {
            results.push(body)
            response.end(JSON.stringify({ success: true }))
        } else {
            response.writeHead(404).end()
        }
    })
    const runnerUrl = await listen(runner)

    const portServer = createServer()
    const healthUrl = await listen(portServer)
    await close(portServer)
    const healthPort = new URL(healthUrl).port
    const spec = `openapi: 3.0.3
info: { title: Test API, version: '1' }
paths:
  /loans/{loanNumber}:
    get:
      operationId: getLoan
      parameters:
        - { name: loanNumber, in: path, required: true, schema: { type: string } }
      responses:
        '200': { description: Loan, content: { application/json: { schema: { $ref: '#/components/schemas/Loan' } } } }
  /loans/search:
    post:
      operationId: searchLoan
      requestBody:
        required: true
        content:
          application/json:
            schema: { type: object, required: [customerNumber], properties: { customerNumber: { type: string } } }
      responses:
        '200': { description: Loan, content: { application/json: { schema: { $ref: '#/components/schemas/Loan' } } } }
components:
  schemas:
    Loan:
      type: object
      required: [loanNumber, status]
      properties: { loanNumber: { type: string }, status: { type: string }, secret: { type: string } }
`
    await writeFile(join(directory, 'api.yaml'), spec)
    await writeFile(join(directory, 'config.json'), JSON.stringify({
        baseUrl: upstreamUrl,
        auth: { header: 'x-api-key', valueEnv: 'TEST_UPSTREAM_KEY' },
        openapi: { specFile: 'api.yaml', operationIds: ['getLoan', 'searchLoan'],
            effects: { searchLoan: 'read' } },
    }))
    const child = spawn(process.execPath, ['--no-warnings', '--import', 'tsx', join(import.meta.dirname, '..', 'cli.ts')], {
        cwd: process.cwd(),
        env: { ...process.env, RAPID_TOKEN: 'run_sandbox_test', RAPID_API_URL: runnerUrl,
            TEST_UPSTREAM_KEY: 'test-upstream-key', BRIDGE_CONFIG_FILE: join(directory, 'config.json'),
            BRIDGE_HEALTH_PORT: healthPort },
        stdio: ['ignore', 'pipe', 'pipe'],
    })
    let childError = ''
    child.stderr.on('data', (chunk: Buffer) => { childError += chunk.toString() })
    try {
        await waitFor(() => registered !== undefined)
        expect((await fetch(`${healthUrl}/live`)).status).toBe(503)
        expect((await fetch(`${healthUrl}/ready`)).status).toBe(503)
        releaseRegistration()
        await waitFor(() => results.length === 2)
        expect((await fetch(`${healthUrl}/live`)).status).toBe(200)
        expect((await fetch(`${healthUrl}/ready`)).status).toBe(200)
        expect(registered).toMatchObject({ immutableContracts: true,
            functions: [expect.objectContaining({ name: 'getLoan', isRetryable: true }),
                expect.objectContaining({ name: 'searchLoan', isRetryable: false })] })
        expect(upstreamCalls.sort()).toEqual(['GET /loans/L-1', 'POST /loans/search'])
        expect(results).toEqual(expect.arrayContaining([
            { invocationId: 'get-1', success: true, data: { loanNumber: 'L-1', status: 'active' } },
            { invocationId: 'post-1', success: true, data: { loanNumber: 'L-1', status: 'active' } },
        ]))
    } finally {
        releaseRegistration()
        child.kill('SIGTERM')
        await Promise.race([once(child, 'exit'), new Promise((resolve) => setTimeout(resolve, 3_000))])
        if (child.exitCode === null) child.kill('SIGKILL')
        await Promise.all([close(upstream), close(runner), rm(directory, { recursive: true, force: true })])
    }
    expect(childError).toBe('')
})
