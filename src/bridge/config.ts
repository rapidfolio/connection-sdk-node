import { z } from 'zod'

import { OpenApiImportSchema } from './import-openapi.js'

const OperationSchema = z.object({
    name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
    description: z.string().min(1),
    method: z.enum(['GET', 'POST']).default('GET'),
    effect: z.enum(['read', 'write']).optional(),
    path: z.string().startsWith('/'),
    inputs: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/), z.enum(['string', 'number', 'boolean'])),
    query: z.record(z.string(), z.string()).default({}),
    body: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/), z.string()).default({}),
    responseFields: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/), z.enum(['string', 'number', 'boolean'])),
    notFoundIsEmpty: z.boolean().default(false),
    timeoutMs: z.number().int().min(1_000).max(60_000).default(20_000),
})

export const BridgeConfigSchema = z.object({
    baseUrl: z.url(),
    auth: z.object({
        header: z.string().regex(/^[a-zA-Z][a-zA-Z0-9-]*$/),
        valueEnv: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/),
    }),
    operations: z.array(OperationSchema).min(1).max(100),
}).superRefine((config, ctx) => {
    const url = new URL(config.baseUrl)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
        ctx.addIssue({ code: 'custom', message: 'baseUrl must be an HTTP origin without credentials, path, query, or fragment' })
    }
    const names = new Set<string>()
    for (const operation of config.operations) {
        if (names.has(operation.name)) {
            ctx.addIssue({ code: 'custom', message: `Duplicate operation: ${operation.name}` })
        }
        names.add(operation.name)
        if (operation.path.startsWith('//') || operation.path.split('/').includes('..')) {
            ctx.addIssue({ code: 'custom', message: `Invalid path for ${operation.name}` })
        }
        if (Object.keys(operation.responseFields).length === 0) {
            ctx.addIssue({ code: 'custom', message: `No response fields for ${operation.name}` })
        }
        const placeholders = [...operation.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1])
        if (operation.method === 'GET' && Object.keys(operation.body).length) {
            ctx.addIssue({ code: 'custom', message: `GET operation ${operation.name} cannot have a body` })
        }
        if (operation.method === 'POST' && !operation.effect) {
            ctx.addIssue({ code: 'custom', message: `POST operation ${operation.name} requires an effect` })
        }
        if (operation.method === 'GET' && operation.effect === 'write') {
            ctx.addIssue({ code: 'custom', message: `GET operation ${operation.name} cannot have a write effect` })
        }
        for (const field of [...placeholders, ...Object.values(operation.query), ...Object.values(operation.body)]) {
            if (!Object.hasOwn(operation.inputs, field)) {
                ctx.addIssue({ code: 'custom', message: `Unknown input ${field} in ${operation.name}` })
            }
        }
    }
})

export type BridgeConfig = z.infer<typeof BridgeConfigSchema>
export type BridgeOperation = BridgeConfig['operations'][number]

export const BridgeFileSchema = z.object({
    baseUrl: z.url(),
    auth: BridgeConfigSchema.shape.auth,
    operations: z.array(OperationSchema).default([]),
    openapi: OpenApiImportSchema.optional(),
})
