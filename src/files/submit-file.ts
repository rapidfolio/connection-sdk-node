import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { basename, extname } from 'node:path'

import { z } from 'zod'

import type { FileIntakeConfig } from './config.js'

const MAX_FILE_BYTES = 50 * 1024 * 1024
const UploadResponse = z.object({ files: z.array(z.object({ fileId: z.string().min(1) })).min(1) })
const RunResponse = z.object({ runId: z.string().min(1), statusUrl: z.string().optional() })

const mimeTypes: Record<string, string> = {
    '.csv': 'text/csv', '.tsv': 'text/tab-separated-values',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg', '.tif': 'image/tiff', '.tiff': 'image/tiff',
    '.gif': 'image/gif', '.bmp': 'image/bmp',
}

async function post(url: URL, token: string, body: BodyInit): Promise<Response> {
    const response = await fetch(url, {
        method: 'POST',
        headers: {
            authorization: `Bearer ${token}`,
            ...(typeof body === 'string' ? { 'content-type': 'application/json' } : {}),
        },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(60_000),
    })
    if (!response.ok) throw new Error(`${url.pathname} returned HTTP ${response.status}`)
    return response
}

export async function submitFile(config: FileIntakeConfig, filePath: string, token: string): Promise<string> {
    const mimeType = mimeTypes[extname(filePath).toLowerCase()]
    if (!mimeType) throw new Error('Unsupported file type')
    if ((await lstat(filePath)).isSymbolicLink()) throw new Error('Symbolic links are not supported')
    const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW)
    let bytes: Buffer
    try {
        const file = await handle.stat()
        if (!file.isFile() || file.size === 0 || file.size > MAX_FILE_BYTES) throw new Error('File must be regular and between 1 byte and 50 MiB')
        const chunks: Buffer[] = []
        const block = Buffer.allocUnsafe(64 * 1024)
        let size = 0
        while (true) {
            const { bytesRead } = await handle.read(block, 0, block.length, null)
            if (bytesRead === 0) break
            size += bytesRead
            if (size > MAX_FILE_BYTES) throw new Error('File exceeded 50 MiB while reading')
            chunks.push(Buffer.from(block.subarray(0, bytesRead)))
        }
        bytes = Buffer.concat(chunks, size)
    } finally {
        await handle.close()
    }
    const form = new FormData()
    form.append('files', new Blob([new Uint8Array(bytes)], { type: mimeType }), basename(filePath))
    const uploadUrl = new URL('/v1/files', config.apiBaseUrl)
    const uploaded = UploadResponse.parse(await (await post(uploadUrl, token, form)).json())
    const runUrl = new URL(`/v1/procedures/${config.procedureId}/${config.environment}`, config.apiBaseUrl)
    const body = JSON.stringify({ data: { [config.inputName]: {
        fileId: uploaded.files[0].fileId,
        documentType: config.documentType,
    } } })
    const run = RunResponse.parse(await (await post(runUrl, token, body)).json())
    return run.runId
}
