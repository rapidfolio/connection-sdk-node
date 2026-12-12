import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { loadBridgeConfig } from '../load-config.js'

const directories: string[] = []
afterEach(async () => {
    await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

async function fixture(spec: string, ids: string[], effects: Record<string, 'read' | 'write'> = {}) {
    const directory = await mkdtemp(join(tmpdir(), 'rapid-openapi-'))
    directories.push(directory)
    await writeFile(join(directory, 'api.yaml'), spec)
    const config = join(directory, 'bridge.json')
    await writeFile(config, JSON.stringify({
        baseUrl: 'http://internal.example',
        auth: { header: 'x-api-key', valueEnv: 'INTERNAL_KEY' },
        openapi: { specFile: 'api.yaml', operationIds: ids, effects },
    }))
    return config
}

const spec = `
openapi: 3.0.3
info: { title: Loan API, version: '1' }
paths:
  /loans/{loanNumber}:
    get:
      operationId: getLoan
      summary: Read loan
      parameters:
        - name: loanNumber
          in: path
          required: true
          schema: { type: string }
      responses:
        '200':
          description: Loan
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Loan'
    post:
      operationId: updateLoan
      summary: Update a fictional loan
      parameters:
        - name: loanNumber
          in: path
          required: true
          schema: { type: string }
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [status]
              properties:
                status: { type: string }
      responses:
        '200':
          description: Updated loan
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Loan'
components:
  schemas:
    Loan:
      type: object
      required: [loanNumber, status]
      properties:
        loanNumber: { type: string }
        status: { type: string }
        secret: { type: string }
`

describe('local OpenAPI import', () => {
    it('imports selected GETs and exposes only required primitive response fields', async () => {
        const config = await loadBridgeConfig(await fixture(spec, ['getLoan']))
        expect(config.operations).toEqual([expect.objectContaining({
            name: 'getLoan', path: '/loans/{loanNumber}',
            inputs: { loanNumber: 'string' },
            responseFields: { loanNumber: 'string', status: 'string' },
        })])
    })

    it('imports an explicitly selected POST with a typed JSON body', async () => {
        const config = await loadBridgeConfig(await fixture(spec, ['updateLoan'], { updateLoan: 'write' }))
        expect(config.operations).toEqual([expect.objectContaining({
            name: 'updateLoan', method: 'POST', effect: 'write', path: '/loans/{loanNumber}',
            inputs: { loanNumber: 'string', status: 'string' },
            body: { status: 'status' },
        })])
    })

    it('rejects a POST without an explicit effect', async () => {
        await expect(loadBridgeConfig(await fixture(spec, ['updateLoan'])))
            .rejects.toThrow('POST requires an explicit read or write effect')
    })

    it('does not expose an unselected POST', async () => {
        const config = await loadBridgeConfig(await fixture(spec, ['getLoan']))
        expect(config.operations.map((operation) => operation.name)).toEqual(['getLoan'])
    })

    it('rejects a cyclic local reference', async () => {
        const cyclic = spec.replace("$ref: '#/components/schemas/Loan'", "$ref: '#/components/schemas/Loan'")
            .replace('type: object\n      required:', "$ref: '#/components/schemas/Loan'\n      required:")
        await expect(loadBridgeConfig(await fixture(cyclic, ['getLoan'])))
            .rejects.toThrow('cyclic OpenAPI reference')
    })

    it('rejects a spec path outside the config directory', async () => {
        const config = await fixture(spec, ['getLoan'])
        const source = JSON.parse(await readFile(config, 'utf8'))
        source.openapi.specFile = '/etc/passwd'
        await writeFile(config, JSON.stringify(source))
        await expect(loadBridgeConfig(config)).rejects.toThrow('OpenAPI spec must be inside')
    })

    it('rejects a spec symlink that points outside the config directory', async () => {
        const config = await fixture(spec, ['getLoan'])
        const outside = await mkdtemp(join(tmpdir(), 'rapid-openapi-outside-'))
        directories.push(outside)
        await writeFile(join(outside, 'api.yaml'), spec)
        await symlink(join(outside, 'api.yaml'), join(dirname(config), 'link.yaml'))
        const source = JSON.parse(await readFile(config, 'utf8'))
        source.openapi.specFile = 'link.yaml'
        await writeFile(config, JSON.stringify(source))
        await expect(loadBridgeConfig(config)).rejects.toThrow('OpenAPI spec must be inside')
    })

    it('rejects an oversized local spec before parsing', async () => {
        const config = await fixture(spec, ['getLoan'])
        await writeFile(join(dirname(config), 'api.yaml'), 'x'.repeat(5 * 1024 * 1024 + 1))
        await expect(loadBridgeConfig(config)).rejects.toThrow('OpenAPI spec exceeds 5 MiB')
    })
})
