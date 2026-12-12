import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, it } from 'vitest'

it('submits a local file through the CLI, upload API, and procedure run API', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'rapid-file-process-'))
    const requests: { path: string; body: string }[] = []
    const api = createServer(async (request, response) => {
        const chunks: Buffer[] = []
        for await (const chunk of request) chunks.push(Buffer.from(chunk))
        requests.push({ path: request.url ?? '', body: Buffer.concat(chunks).toString('utf8') })
        if (request.headers.authorization !== 'Bearer test-workspace-key') {
            response.writeHead(401).end()
            return
        }
        response.setHeader('content-type', 'application/json')
        if (request.url === '/v1/files') {
            response.end(JSON.stringify({ files: [{ fileId: 'wf_e2e' }] }))
        } else if (request.url === '/v1/procedures/proc_test/sandbox') {
            response.writeHead(202).end(JSON.stringify({ runId: 'run_e2e' }))
        } else {
            response.writeHead(404).end()
        }
    })
    await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve))
    const address = api.address()
    if (!address || typeof address === 'string') throw new Error('Expected TCP address')
    const apiBaseUrl = `http://127.0.0.1:${address.port}`
    const config = join(directory, 'config.json')
    const file = join(directory, 'application.pdf')
    await writeFile(config, JSON.stringify({ apiBaseUrl, apiKeyEnv: 'TEST_WORKSPACE_KEY',
        procedureId: 'proc_test', environment: 'sandbox', inputName: 'applicationForm',
        documentType: 'APPLICATION' }))
    await writeFile(file, '%PDF-1.7 fictional')

    const child = spawn(process.execPath, ['--no-warnings', '--import', 'tsx',
        join(import.meta.dirname, '..', 'cli.ts'), config, file], {
        cwd: process.cwd(),
        env: { ...process.env, TEST_WORKSPACE_KEY: 'test-workspace-key' },
        stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    try {
        const [code] = await once(child, 'exit')
        expect(code, stderr).toBe(0)
        expect(stdout.trim()).toBe('run_e2e')
        expect(requests.map((request) => request.path)).toEqual([
            '/v1/files', '/v1/procedures/proc_test/sandbox',
        ])
        expect(requests[0].body).toContain('%PDF-1.7 fictional')
        expect(JSON.parse(requests[1].body)).toEqual({ data: { applicationForm: {
            fileId: 'wf_e2e', documentType: 'APPLICATION',
        } } })
    } finally {
        api.closeAllConnections()
        await new Promise<void>((resolve) => api.close(() => resolve()))
        await rm(directory, { recursive: true, force: true })
    }
})
