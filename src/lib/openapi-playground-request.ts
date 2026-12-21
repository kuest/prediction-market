export const PLAYGROUND_REQUEST_HEADER = 'x-kuest-playground'

export function preparePlaygroundRequest(request: RequestInit): RequestInit {
  const headers = new Headers(request.headers)
  headers.set(PLAYGROUND_REQUEST_HEADER, '1')
  return { ...request, headers }
}
