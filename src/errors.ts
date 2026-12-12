export class ConnectionHandlerError extends Error {
    constructor(
        readonly code: string,
        message: string,
    ) {
        super(message)
        this.name = 'ConnectionHandlerError'
    }
}
