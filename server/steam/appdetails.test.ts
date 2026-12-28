import { afterEach, describe, expect, it, vi } from 'vitest'
import { openDatabase, type Db } from '../db/database'
import { fetchAppDetails } from './appdetails'

const APP_ID = 1086940
const EXPIRES_AT_SECONDS = 1_799_085_600
const EXPIRES_AT_MS = EXPIRES_AT_SECONDS * 1000

function appDetailsPayload(overrides: Record<string, unknown> = {}): unknown {
  return {
    [String(APP_ID)]: {
      success: true,
      data: {
        type: 'game',
        steam_appid: APP_ID,
        name: 'Baldur\u0027s Gate 3',
        is_free: false,
        release_date: { coming_soon: false, date: '3 Aug, 2023' },
        price_overview: {
          currency: 'CNY',
          initial: 26800,
          final: 17420,
          discount_percent: 35,
          initial_formatted: '\u00a5 268.00',
          final_formatted: '\u00a5 174.20',
        },
        ...overrides,
      },
    },
  }
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function storePageHtml(appid: number, endDateSeconds: number): string {
  const props = {
    rgPayloads: [
      {
        rgStoreItems: [
          {
            id: appid,
            appid,
            best_purchase_option: {
              active_discounts: [
                {
                  discount_amount: '9380',
                  discount_description: '#discount_desc_preset_special',
                  discount_end_date: endDateSeconds,
                  master_sub_appid: null,
                },
              ],
            },
          },
        ],
      },
    ],
  }
  const encoded = JSON.stringify(props)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
  return `<div data-featuretarget="apppage-store-browse-cache" data-props="${encoded}"></div>`
}

let db: Db | null = null

function memoryDb(): Db {
  db = openDatabase(':memory:')
  return db
}

afterEach(() => {
  vi.unstubAllGlobals()
  db?.close()
  db = null
})

describe('fetchAppDetails discount expiration', () => {
  it('fills discountExpiresAt from the store page when appdetails omits it', async () => {
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input)
        calls.push(url)
        if (url.includes('/api/appdetails')) return jsonResponse(appDetailsPayload())
        if (url.includes(`/app/${APP_ID}/`)) {
          return new Response(storePageHtml(APP_ID, EXPIRES_AT_SECONDS), {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          })
        }
        throw new Error(`unexpected URL: ${url}`)
      }),
    )

    const result = await fetchAppDetails(memoryDb(), APP_ID, 'cn', 'schinese', {
      now: () => 1_800_000_000_000,
    })

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.app.price?.discountExpiresAt).toBe(EXPIRES_AT_MS)
    expect(result.app.priceState).toMatchObject({
      status: 'priced',
      price: { discountExpiresAt: EXPIRES_AT_MS },
    })
    expect(
      calls.some(
        (url) =>
          url.includes(`/app/${APP_ID}/`) && url.includes('cc=cn') && url.includes('l=schinese'),
      ),
    ).toBe(true)
  })

  it('keeps the appdetails result when the store page cannot be fetched', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input)
        if (url.includes('/api/appdetails')) return jsonResponse(appDetailsPayload())
        throw new Error('store page unavailable')
      }),
    )

    const result = await fetchAppDetails(memoryDb(), APP_ID, 'cn', 'schinese', {
      now: () => 1_800_000_000_000,
    })

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.app.price?.discountPercent).toBe(35)
    expect(result.app.price?.discountExpiresAt).toBeNull()
  })

  it('does not request the store page when the app is not discounted', async () => {
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input)
        calls.push(url)
        return jsonResponse(
          appDetailsPayload({
            price_overview: {
              currency: 'CNY',
              initial: 26800,
              final: 26800,
              discount_percent: 0,
            },
          }),
        )
      }),
    )

    const result = await fetchAppDetails(memoryDb(), APP_ID, 'cn', 'schinese', {
      now: () => 1_800_000_000_000,
    })

    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.app.price?.discountExpiresAt).toBeNull()
    expect(calls).toHaveLength(1)
  })
})
