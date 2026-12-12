import { createServer } from 'node:http'

const expectedKey = process.env.LOAN_API_KEY
if (!expectedKey) throw new Error('Set LOAN_API_KEY')

createServer(async (request, response) => {
    if (request.headers['x-api-key'] !== expectedKey) {
        response.writeHead(401).end()
        return
    }
    if (request.method === 'POST' && request.url === '/loans/search') {
        const chunks = []
        for await (const chunk of request) chunks.push(chunk)
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (body.customerNumber !== 'C-456') {
            response.writeHead(404).end()
            return
        }
    } else if (request.method !== 'GET' || request.url !== '/loans/L-123') {
        response.writeHead(404).end()
        return
    }
    response.writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({
            loanNumber: 'L-123',
            status: 'active',
            customerNumber: 'C-456',
        }))
}).listen(8081, '0.0.0.0')
