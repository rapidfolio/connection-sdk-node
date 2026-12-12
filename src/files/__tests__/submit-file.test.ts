import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { FileIntakeConfigSchema } from '../config.js'
import { submitFile } from '../submit-file.js'

let server: Server
let directory: string
let baseUrl: string
const requests: string[] = []
const bodies: string[] = []
let rejectRun = false

beforeEach(async () => {
    requests.length = 0
    bodies.length = 0
    rejectRun = false
    directory = await mkdtemp(join(tmpdir(), 'rapid-files-'))
    server = createServer(async (request, response) => {
        requests.push(request.url ?? '')
        const chunks: Buffer[] = []
        for await (const chunk of request) chunks.push(Buffer.from(chunk))
        bodies.push(Buffer.concat(chunks).toString('utf8'))
        if (request.headers.authorization !== 'Bearer test-key') {
            response.writeHead(401).end()
            return
        }
        if (request.url === '/v1/files') {
            response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ files: [{ fileId: 'wf_test' }] }))
            return
        }
        response.writeHead(rejectRun ? 400 : 202, { 'content-type': 'application/json' })
            .end(JSON.stringify({ runId: 'run_test' }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected TCP address')
    baseUrl = `http://127.0.0.1:${address.port}`
})

afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
})

function config() {
    return FileIntakeConfigSchema.parse({ apiBaseUrl: baseUrl, apiKeyEnv: 'TEST_KEY',
        procedureId: 'proc_123', environment: 'sandbox', inputName: 'applicationForm', documentType: 'APPLICATION' })
}

describe('private file intake', () => {
    it('uploads a supported file and starts the configured procedure', async () => {
        const file = join(directory, 'application.pdf')
        await writeFile(file, '%PDF-1.7')
        await expect(submitFile(config(), file, 'test-key')).resolves.toBe('run_test')
        expect(requests).toEqual(['/v1/files', '/v1/procedures/proc_123/sandbox'])
        expect(bodies[0]).toContain('application.pdf')
        expect(bodies[0]).toContain('%PDF-1.7')
        expect(JSON.parse(bodies[1])).toEqual({ data: { applicationForm: {
            fileId: 'wf_test', documentType: 'APPLICATION',
        } } })
    })

    it('rejects unsupported files before contacting the API', async () => {
        const file = join(directory, 'application.exe')
        await writeFile(file, 'unsafe')
        await expect(submitFile(config(), file, 'test-key')).rejects.toThrow('Unsupported file type')
        expect(requests).toEqual([])
    })

    it('rejects a symbolic link before uploading', async () => {
        const target = join(directory, 'target.pdf')
        const link = join(directory, 'application.pdf')
        await writeFile(target, '%PDF-1.7')
        await symlink(target, link)
        await expect(submitFile(config(), link, 'test-key')).rejects.toThrow()
        expect(requests).toEqual([])
    })

    it('surfaces a rejected procedure run', async () => {
        rejectRun = true
        const file = join(directory, 'application.pdf')
        await writeFile(file, '%PDF-1.7')
        await expect(submitFile(config(), file, 'test-key')).rejects.toThrow('returned HTTP 400')
    })
})
