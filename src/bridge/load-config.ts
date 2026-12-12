import { readFile, realpath } from 'node:fs/promises'
import { dirname, resolve, sep } from 'node:path'

import { BridgeConfigSchema, BridgeFileSchema } from './config.js'
import { importOpenApi } from './import-openapi.js'

export async function loadBridgeConfig(file: string) {
    const source = BridgeFileSchema.parse(JSON.parse(await readFile(file, 'utf8')))
    let imported: Awaited<ReturnType<typeof importOpenApi>> = []
    if (source.openapi) {
        const root = await realpath(dirname(file))
        const spec = await realpath(resolve(root, source.openapi.specFile))
        if (!spec.startsWith(`${root}${sep}`)) throw new Error('OpenAPI spec must be inside the config directory')
        imported = await importOpenApi(spec, source.openapi.operationIds, source.openapi.effects)
    }
    return BridgeConfigSchema.parse({
        baseUrl: source.baseUrl,
        auth: source.auth,
        operations: [...source.operations, ...imported],
    })
}
