export class AuthenticationUnavailableError extends Error {
  constructor() {
    super('Authentication temporarily unavailable.')
    this.name = 'AuthenticationUnavailableError'
  }
}
