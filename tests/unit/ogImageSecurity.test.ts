import { beforeEach, describe, expect, it, mock } from 'bun:test'
import { lookup } from 'node:dns/promises'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import sharp from 'sharp'

import {
  fetchSafeSyncImageResponse,
  isPublicIpAddress,
  normalizeOutboundImageUrl,
  resolveSyncImageMeta,
  resolveTrustedOgImageSource,
  validateOutboundImageUrl,
} from '@/lib/og-image-security'

import { hoisted, mocked } from '../bun-test-helpers'

const dnsMocks = hoisted(() => ({
  lookup: mock(),
}))

void mock.module('node:dns/promises', () => ({
  default: {
    lookup: dnsMocks.lookup,
  },
  lookup: dnsMocks.lookup,
}))

const lookupMock = mocked(lookup)

describe('oG image security helpers', () => {
  beforeEach(() => {
    lookupMock.mockReset()
  })

  it('normalizes public HTTP(S) image URLs', () => {
    expect(normalizeOutboundImageUrl(' https://cdn.example.com/avatar.png ')).toBe('https://cdn.example.com/avatar.png')
    expect(normalizeOutboundImageUrl('/avatar.png', { siteUrl: 'https://kuest.example' })).toBe(
      'https://kuest.example/avatar.png',
    )
  })

  it('rejects local, private, single-label, credentialed, and unsupported URLs', () => {
    expect(normalizeOutboundImageUrl('http://localhost:3000/avatar.png')).toBe('')
    expect(normalizeOutboundImageUrl('http://127.0.0.1/avatar.png')).toBe('')
    expect(normalizeOutboundImageUrl('http://2130706433/avatar.png')).toBe('')
    expect(normalizeOutboundImageUrl('http://10.0.0.12/avatar.png')).toBe('')
    expect(normalizeOutboundImageUrl('http://169.254.169.254/latest/meta-data')).toBe('')
    expect(normalizeOutboundImageUrl('http://metadata/avatar.png')).toBe('')
    expect(normalizeOutboundImageUrl('https://user:pass@example.com/avatar.png')).toBe('')
    expect(normalizeOutboundImageUrl('file:///etc/passwd')).toBe('')
  })

  it('classifies public and non-public IP ranges', () => {
    expect(isPublicIpAddress('8.8.8.8')).toBe(true)
    expect(isPublicIpAddress('2606:4700:4700::1111')).toBe(true)
    expect(isPublicIpAddress('0.0.0.0')).toBe(false)
    expect(isPublicIpAddress('127.0.0.1')).toBe(false)
    expect(isPublicIpAddress('192.168.1.10')).toBe(false)
    expect(isPublicIpAddress('::1')).toBe(false)
    expect(isPublicIpAddress('fc00::1')).toBe(false)
    expect(isPublicIpAddress('fe80::1')).toBe(false)
    expect(isPublicIpAddress('fec0::1')).toBe(false)
    expect(isPublicIpAddress('::ffff:127.0.0.1')).toBe(false)
    expect(isPublicIpAddress('::ffff:7f00:1')).toBe(false)
  })

  it('preserves trusted data image sources without outbound resolution', async () => {
    const logo = 'data:image/svg+xml;utf8,%3Csvg%20viewBox%3D%220%200%201%201%22%2F%3E'

    await expect(resolveTrustedOgImageSource(logo)).resolves.toBe(logo)
    expect(lookupMock).not.toHaveBeenCalled()
  })

  it('rejects hostnames that resolve to a private address', async () => {
    dnsMocks.lookup.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.5', family: 4 },
    ])

    await expect(validateOutboundImageUrl('https://cdn.example.com/avatar.png')).resolves.toBe(false)
  })

  it('allows hostnames only when every resolved address is public', async () => {
    dnsMocks.lookup.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:4700:4700::1111', family: 6 },
    ])

    await expect(validateOutboundImageUrl('https://cdn.example.com/avatar.png')).resolves.toBe(true)
  })
})

const requestMock = mock()
const httpsModule = await import('node:https')
const httpModule = await import('node:http')
void mock.module('node:https', () => ({ ...httpsModule, request: requestMock }))
void mock.module('node:http', () => ({ ...httpModule, request: requestMock }))

function respond(statusCode: number, headers: Record<string, string>, body: Uint8Array = new Uint8Array()) {
  requestMock.mockImplementationOnce((_: unknown, callback: (response: unknown) => void) => {
    const request = new EventEmitter()
    return Object.assign(request, {
      end() {
        const response = Object.assign(new PassThrough(), { statusCode, headers })
        callback(response)
        response.end(body)
      },
      destroy(error?: Error) {
        if (error) {
          request.emit('error', error)
        }
      },
    })
  })
}

describe('sync image security', () => {
  beforeEach(() => {
    dnsMocks.lookup.mockReset()
    requestMock.mockReset()
  })

  it('rejects private addresses and non-standard ports before connecting', async () => {
    for (const url of [
      'http://127.0.0.1/a',
      'http://169.254.169.254/a',
      'http://[::ffff:127.0.0.1]/a',
      'http://[64:ff9b::a00:1]/a',
      'https://cdn.example.com:8443/a',
    ]) {
      await expect(fetchSafeSyncImageResponse(url, 1000)).resolves.toBeNull()
    }
    expect(requestMock).not.toHaveBeenCalled()
  })

  it('rejects non-public DNS answers before connecting', async () => {
    dnsMocks.lookup.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.5', family: 4 },
    ])
    await expect(fetchSafeSyncImageResponse('https://cdn.example.com/a', 1000)).resolves.toBeNull()
    expect(requestMock).not.toHaveBeenCalled()
  })

  it('rejects a redirect to a privately resolved hostname', async () => {
    dnsMocks.lookup.mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }])
    dnsMocks.lookup.mockResolvedValueOnce([{ address: '192.168.1.7', family: 4 }])
    respond(302, { location: 'https://private.example.com/a' })
    await expect(fetchSafeSyncImageResponse('https://cdn.example.com/a', 1000)).resolves.toBeNull()
    expect(requestMock).toHaveBeenCalledTimes(1)
  })

  it('pins every public redirect hop and preserves valid image bytes', async () => {
    const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } })
      .png()
      .toBuffer()
    dnsMocks.lookup.mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }])
    dnsMocks.lookup.mockResolvedValueOnce([{ address: '8.8.8.8', family: 4 }])
    respond(302, { location: 'https://new.example.com/b' })
    respond(200, { 'content-type': 'application/octet-stream' }, image)
    const response = await fetchSafeSyncImageResponse('https://cdn.example.com/a', 1000)
    expect(response?.body).toEqual(image)
    expect(requestMock.mock.calls[0]?.[0]).toMatchObject({
      hostname: '93.184.216.34',
      servername: 'cdn.example.com',
    })
    expect(requestMock.mock.calls[1]?.[0]).toMatchObject({
      hostname: '8.8.8.8',
      servername: 'new.example.com',
    })
    await expect(resolveSyncImageMeta(response!.contentType, response!.body!)).resolves.toEqual({
      extension: 'png',
      contentType: 'image/png',
    })
  })

  it('rejects text masquerading as images and inconsistent image media types', async () => {
    const raw = new TextEncoder().encode('synthetic non-image response')
    await expect(resolveSyncImageMeta('text/plain', raw)).resolves.toBeNull()
    await expect(resolveSyncImageMeta('image/jpeg', raw)).resolves.toBeNull()
    const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } })
      .jpeg()
      .toBuffer()
    await expect(resolveSyncImageMeta('image/png', image)).resolves.toBeNull()
    await expect(resolveSyncImageMeta('image/jpeg', image)).resolves.toEqual({
      extension: 'jpg',
      contentType: 'image/jpeg',
    })
  })

  it('rejects truncated raster images, SVG, and oversized decoded dimensions', async () => {
    const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } })
      .png()
      .toBuffer()
    await expect(resolveSyncImageMeta('image/png', image.subarray(0, 30))).resolves.toBeNull()
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')
    await expect(resolveSyncImageMeta('application/octet-stream', svg)).resolves.toBeNull()
    const wide = await sharp({ create: { width: 8193, height: 1, channels: 3, background: '#fff' } })
      .png()
      .toBuffer()
    await expect(resolveSyncImageMeta('image/png', wide)).resolves.toBeNull()
    const bomb = await sharp({ create: { width: 4097, height: 4097, channels: 3, background: '#fff' } })
      .png()
      .toBuffer()
    expect(bomb.byteLength).toBeLessThan(10 * 1024 * 1024)
    await expect(resolveSyncImageMeta('image/png', bomb)).resolves.toBeNull()
    const webp = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } })
      .webp()
      .toBuffer()
    await expect(resolveSyncImageMeta('image/webp', webp)).resolves.toEqual({
      extension: 'webp',
      contentType: 'image/webp',
    })
  })

  it('discards non-image response bodies before decoding', async () => {
    dnsMocks.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
    respond(200, { 'content-type': 'text/plain' }, new TextEncoder().encode('synthetic non-image response'))
    await expect(fetchSafeSyncImageResponse('https://cdn.example.com/a', 1000)).resolves.toMatchObject({
      statusCode: 200,
      body: null,
    })
  })

  it('preserves retryable upstream status and discards oversized bodies', async () => {
    dnsMocks.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
    respond(503, {})
    await expect(fetchSafeSyncImageResponse('https://cdn.example.com/a', 1000)).resolves.toMatchObject({
      statusCode: 503,
      body: null,
    })
    respond(200, { 'content-type': 'image/png', 'content-length': String(11 * 1024 * 1024) })
    await expect(fetchSafeSyncImageResponse('https://cdn.example.com/a', 1000)).resolves.toMatchObject({
      statusCode: 200,
      body: null,
    })
  })
})
