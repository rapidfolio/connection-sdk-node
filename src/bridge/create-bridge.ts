import { z } from 'zod'

import { Connection } from '../connection.js'

import type { BridgeConfig, BridgeOperation } from './config.js'

import { executeHttpOperation } from './execute-http-operation.js'

function valueSchema(type: 'string' | 'number' | 'boolean'): z.ZodType {
    return type === 'string' ? z.string() : type === 'number' ? z.number() : z.boolean()
}

function inputSchema(operation: BridgeOperation): z.ZodObject<z.ZodRawShape> {
    const shape: Record<string, z.ZodType> = {}
    for (const [field, type] of Object.entries(operation.inputs)) {
        shape[field] = valueSchema(type)
    }
    return z.object(shape).strict()
}

function outputSchema(operation: BridgeOperation): z.ZodType {
    const shape: Record<string, z.ZodType> = {}
    for (const [field, type] of Object.entries(operation.responseFields)) {
        shape[field] = valueSchema(type)
    }
    const objectSchema = z.object(shape).strict()
    return operation.notFoundIsEmpty ? objectSchema.nullable() : objectSchema
}

export function createBridge(config: BridgeConfig, token?: string): Connection {
    const authValue = process.env[config.auth.valueEnv]
    if (!authValue) throw new Error(`Missing authentication secret: ${config.auth.valueEnv}`)
    const connection = new Connection({ token, immutableContracts: true })
    for (const operation of config.operations) {
        connection.register(operation.name, {
            description: operation.description,
            isRetryable: operation.method === 'GET',
            input: inputSchema(operation),
            output: outputSchema(operation),
            handler: async (args) => executeHttpOperation(config, operation, args, authValue),
        })
    }
    return connection
}
