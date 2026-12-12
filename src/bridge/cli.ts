#!/usr/bin/env node
import { createServer } from 'node:http'

import { z } from 'zod'

import { createBridge } from './create-bridge.js'
import { loadBridgeConfig } from './load-config.js'

const configPath = process.env.BRIDGE_CONFIG_FILE
if (!configPath) throw new Error('Set BRIDGE_CONFIG_FILE to the bridge JSON configuration')
if (!process.env.RAPID_TOKEN) throw new Error('Set RAPID_TOKEN')
const config = await loadBridgeConfig(configPath)
const bridge = createBridge(config)
if (process.argv.includes('--check')) {
    console.info(`Configuration valid: ${config.operations.map((operation) => operation.name).join(', ')}`)
} else {
    const healthPort = z.coerce.number().int().min(1).max(65_535)
        .parse(process.env.BRIDGE_HEALTH_PORT ?? '8080')
    const server = createServer((request, response) => {
        if (request.url === '/live') {
            response.statusCode = bridge.isRunning ? 200 : 503
            response.end(bridge.isRunning ? 'live' : 'starting')
        } else if (request.url === '/ready') {
            response.statusCode = bridge.isReady ? 200 : 503
            response.end(bridge.isReady ? 'ready' : 'offline')
        } else {
            response.writeHead(404).end()
        }
    })
    server.listen(healthPort)
    await bridge.start()

    let stopping = false
    async function stop(): Promise<void> {
        if (stopping) return
        stopping = true
        server.close()
        await bridge.stop()
    }
    process.on('SIGTERM', () => { void stop() })
    process.on('SIGINT', () => { void stop() })
}
