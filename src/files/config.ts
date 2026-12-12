import { z } from 'zod'

export const FileIntakeConfigSchema = z.object({
    apiBaseUrl: z.url().default('https://api.rapidfolio.com'),
    apiKeyEnv: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/),
    procedureId: z.string().regex(/^[a-zA-Z0-9_-]+$/),
    environment: z.enum(['sandbox', 'live']),
    inputName: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
    documentType: z.string().min(1),
}).superRefine((config, ctx) => {
    const url = new URL(config.apiBaseUrl)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
        ctx.addIssue({ code: 'custom', message: 'apiBaseUrl must be an HTTP origin' })
    }
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
        ctx.addIssue({ code: 'custom', message: 'apiBaseUrl must use HTTPS outside local testing' })
    }
})

export type FileIntakeConfig = z.infer<typeof FileIntakeConfigSchema>
