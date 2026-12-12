import { readFile, stat } from 'node:fs/promises'

import YAML from 'yaml'
import { z } from 'zod'

import type { BridgeOperation } from './config.js'

const Primitive = z.enum(['string', 'number', 'integer', 'boolean'])
const MAX_SPEC_BYTES = 5 * 1024 * 1024
const Field = z.object({ type: Primitive }).passthrough()
const Parameter = z.object({ name: z.string(), in: z.enum(['path', 'query']), required: z.boolean().optional(), schema: z.unknown() })
const Response = z.object({ content: z.record(z.string(), z.object({ schema: z.unknown() })).optional() })
const RequestBody = z.object({ required: z.boolean().optional(), content: z.record(z.string(), z.object({ schema: z.unknown() })) })
const Endpoint = z.object({ operationId: z.string(), summary: z.string().optional(), description: z.string().optional(), parameters: z.array(z.unknown()).optional(), requestBody: z.unknown().optional(), responses: z.record(z.string(), z.unknown()) })
const Document = z.object({ openapi: z.string().startsWith('3.'), paths: z.record(z.string(), z.object({ get: z.unknown().optional() }).passthrough()) })

export const OpenApiImportSchema = z.object({
    specFile: z.string().min(1),
    operationIds: z.array(z.string().min(1)).min(1).max(100),
    effects: z.record(z.string(), z.enum(['read', 'write'])).default({}),
})

type JsonRecord = Record<string, unknown>

function record(value: unknown): JsonRecord {
    return z.record(z.string(), z.unknown()).parse(value)
}

function resolve(value: unknown, root: JsonRecord): JsonRecord {
    let current = record(value)
    const seen = new Set<string>()
    while (typeof current.$ref === 'string') {
        const ref = current.$ref
        if (!ref.startsWith('#/') || seen.has(ref)) throw new Error(`Unsupported or cyclic OpenAPI reference: ${ref}`)
        seen.add(ref)
        const target: unknown = ref.slice(2).split('/').reduce<unknown>((part, key) => record(part)[key.replaceAll('~1', '/').replaceAll('~0', '~')], root)
        current = record(target)
    }
    return current
}

function primitive(value: unknown, root: JsonRecord): 'string' | 'number' | 'boolean' {
    const field = Field.parse(resolve(value, root))
    return field.type === 'integer' ? 'number' : field.type
}

function makeOperation(path: string, method: 'GET' | 'POST', effect: 'read' | 'write' | undefined, raw: unknown, root: JsonRecord): BridgeOperation {
    const endpoint = Endpoint.parse(resolve(raw, root))
    const inputs: Record<string, 'string' | 'number' | 'boolean'> = {}
    const query: Record<string, string> = {}
    const body: Record<string, string> = {}
    const parameters = endpoint.parameters ?? []
    for (const rawParameter of parameters) {
        const parameter = Parameter.parse(resolve(rawParameter, root))
        if (!parameter.required) throw new Error(`${endpoint.operationId}: optional parameters need an explicit bridge mapping`)
        if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(parameter.name)) throw new Error(`${endpoint.operationId}: unsupported parameter name ${parameter.name}`)
        inputs[parameter.name] = primitive(parameter.schema, root)
        if (parameter.in === 'query') query[parameter.name] = parameter.name
    }
    if (endpoint.requestBody) {
        if (method !== 'POST') throw new Error(`${endpoint.operationId}: GET cannot have a request body`)
        const request = RequestBody.parse(resolve(endpoint.requestBody, root))
        if (request.required !== true) throw new Error(`${endpoint.operationId}: optional request bodies need an explicit bridge mapping`)
        const json = request.content['application/json']
        if (!json) throw new Error(`${endpoint.operationId}: request body must be JSON`)
        const schema = resolve(json.schema, root)
        if (schema.type !== 'object') throw new Error(`${endpoint.operationId}: request body must be an object`)
        const properties = record(schema.properties)
        const required = z.array(z.string()).parse(schema.required)
        if (required.length !== Object.keys(properties).length) {
            throw new Error(`${endpoint.operationId}: optional body fields need an explicit bridge mapping`)
        }
        for (const field of required) {
            if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(field) || Object.hasOwn(inputs, field)) {
                throw new Error(`${endpoint.operationId}: unsupported or duplicate body field ${field}`)
            }
            inputs[field] = primitive(properties[field], root)
            body[field] = field
        }
    }
    const success = endpoint.responses['200'] ?? endpoint.responses['201']
    if (!success) throw new Error(`${endpoint.operationId}: no JSON success response`)
    const response = Response.parse(resolve(success, root))
    const schema = response.content?.['application/json']?.schema
    const responseObject = resolve(schema, root)
    if (responseObject.type !== 'object') throw new Error(`${endpoint.operationId}: response must be a JSON object`)
    const properties = record(responseObject.properties)
    const required = z.array(z.string()).parse(responseObject.required)
    const responseFields: Record<string, 'string' | 'number' | 'boolean'> = {}
    for (const field of required) {
        if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(field)) throw new Error(`${endpoint.operationId}: unsupported response field ${field}`)
        responseFields[field] = primitive(properties[field], root)
    }
    if (!Object.keys(responseFields).length) throw new Error(`${endpoint.operationId}: no required primitive response fields`)
    return {
        name: endpoint.operationId,
        description: endpoint.summary ?? endpoint.description ?? endpoint.operationId,
        method,
        effect,
        path,
        inputs,
        query,
        body,
        responseFields,
        notFoundIsEmpty: false,
        timeoutMs: 20_000,
    }
}

export async function importOpenApi(specFile: string, operationIds: string[], effects: Record<string, 'read' | 'write'> = {}): Promise<BridgeOperation[]> {
    if ((await stat(specFile)).size > MAX_SPEC_BYTES) throw new Error('OpenAPI spec exceeds 5 MiB')
    const bytes = await readFile(specFile)
    if (bytes.byteLength > MAX_SPEC_BYTES) throw new Error('OpenAPI spec exceeds 5 MiB')
    const source = bytes.toString('utf8')
    const parsed: unknown = YAML.parse(source)
    const root = record(parsed)
    const document = Document.parse(root)
    const selected = new Set(operationIds)
    if (selected.size !== operationIds.length) throw new Error('Duplicate selected OpenAPI operationId')
    const operations: BridgeOperation[] = []
    const supportedMethods: ('GET' | 'POST')[] = ['GET', 'POST']
    for (const [path, methods] of Object.entries(document.paths)) {
        for (const method of supportedMethods) {
            const raw = methods[method.toLowerCase()]
            if (!raw) continue
            const endpoint = Endpoint.parse(resolve(raw, root))
            if (selected.has(endpoint.operationId)) {
                if (method === 'POST' && !effects[endpoint.operationId]) {
                    throw new Error(`${endpoint.operationId}: POST requires an explicit read or write effect`)
                }
                if (Array.isArray(methods.parameters) && methods.parameters.length) {
                    throw new Error(`${endpoint.operationId}: path-level parameters need an explicit bridge mapping`)
                }
                operations.push(makeOperation(path, method, effects[endpoint.operationId], raw, root))
            }
        }
    }
    const found = new Set(operations.map((operation) => operation.name))
    const missing = operationIds.filter((id) => !found.has(id))
    if (missing.length) throw new Error(`Selected GET/POST operations not found: ${missing.join(', ')}`)
    return operations
}
