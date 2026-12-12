import { ConnectionHandlerError } from '../errors.js'

import type { BridgeConfig, BridgeOperation } from './config.js'

const MAX_BODY_BYTES = 400 * 1024

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function inputValue(args: Record<string, unknown>, field: string): string {
    const value = args[field]
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
        throw new ConnectionHandlerError('INPUT_INVALID', `Invalid input: ${field}`)
    }
    return String(value)
}

function pathValue(args: Record<string, unknown>, field: string): string {
    const value = inputValue(args, field)
    if (value === '.' || value === '..' || value.includes('/') || value.includes('\\')) {
        throw new ConnectionHandlerError('INPUT_INVALID', `Invalid path input: ${field}`)
    }
    return encodeURIComponent(value)
}

async function readLimitedJson(response: Response): Promise<unknown> {
    if (!response.body) throw new ConnectionHandlerError('INVALID_RESPONSE', 'Empty API response')
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
        while (true) {
            const { done, value } = await reader.read()
            if (done) break
            size += value.byteLength
            if (size > MAX_BODY_BYTES) {
                await reader.cancel()
                throw new ConnectionHandlerError('RESULT_TOO_LARGE', 'API response exceeded 400 KB')
            }
            chunks.push(value)
        }
    } finally {
        reader.releaseLock()
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
        throw new ConnectionHandlerError('INVALID_RESPONSE', 'API returned invalid JSON')
    }
}

export async function executeHttpOperation(
    config: BridgeConfig,
    operation: BridgeOperation,
    args: Record<string, unknown>,
    authValue: string,
): Promise<Record<string, unknown> | null> {
    const path = operation.path.replace(/\{([^}]+)\}/g, (_, field: string) =>
        pathValue(args, field),
    )
    const url = new URL(path, config.baseUrl)
    if (url.origin !== new URL(config.baseUrl).origin) {
        throw new ConnectionHandlerError('INPUT_INVALID', 'Request target is outside the configured API')
    }
    for (const [key, field] of Object.entries(operation.query)) {
        url.searchParams.set(key, inputValue(args, field))
    }
    const requestBody = operation.method === 'POST'
        ? JSON.stringify(Object.fromEntries(Object.entries(operation.body).map(([key, field]) => [key, args[field]])))
        : undefined

    let response: Response
    try {
        response = await fetch(url, {
            method: operation.method,
            headers: { [config.auth.header]: authValue, accept: 'application/json',
                ...(requestBody ? { 'content-type': 'application/json' } : {}) },
            body: requestBody,
            redirect: 'manual',
            signal: AbortSignal.timeout(operation.timeoutMs),
        })
    } catch (error) {
        const code = error instanceof Error && error.name === 'TimeoutError'
            ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE'
        throw new ConnectionHandlerError(code, 'The internal API did not respond')
    }
    if (response.status >= 300 && response.status < 400) {
        throw new ConnectionHandlerError('REDIRECT_REJECTED', 'The internal API redirected the request')
    }
    if (response.status === 404 && operation.notFoundIsEmpty) return null
    if (!response.ok) {
        throw new ConnectionHandlerError('UPSTREAM_STATUS', `The internal API returned HTTP ${response.status}`)
    }
    const body = await readLimitedJson(response)
    if (!isRecord(body)) {
        throw new ConnectionHandlerError('INVALID_RESPONSE', 'Expected a JSON object')
    }
    const fields = Object.keys(operation.responseFields)
    const projected = Object.fromEntries(fields.map((field) => [field, body[field]]))
    for (const field of fields) {
        if (!Object.hasOwn(body, field)) {
            throw new ConnectionHandlerError('INVALID_RESPONSE', `Missing response field: ${field}`)
        }
        if (typeof body[field] !== operation.responseFields[field]) {
            throw new ConnectionHandlerError('INVALID_RESPONSE', `Invalid response field: ${field}`)
        }
    }
    if (Buffer.byteLength(JSON.stringify(projected), 'utf8') > MAX_BODY_BYTES) {
        throw new ConnectionHandlerError('RESULT_TOO_LARGE', 'Projected result exceeded 400 KB')
    }
    return projected
}
