#!/usr/bin/env node
import { readFile } from 'node:fs/promises'

import { FileIntakeConfigSchema } from './config.js'
import { submitFile } from './submit-file.js'

const [configPath, filePath] = process.argv.slice(2)
if (!configPath || !filePath) throw new Error('Usage: rapidfolio-private-files <config.json> <file>')
const config = FileIntakeConfigSchema.parse(JSON.parse(await readFile(configPath, 'utf8')))
const token = process.env[config.apiKeyEnv]
if (!token) throw new Error(`Missing API key: ${config.apiKeyEnv}`)
console.info((await submitFile(config, filePath, token)))
