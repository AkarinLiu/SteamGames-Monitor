import { env } from '../env'
import type { SteamRateLimiter } from '../monitor/rateLimiter'
import { fetchText } from './client'
import { asTimestampMs } from './normalize'

export interface StorePageOptions {
  limiter?: SteamRateLimiter
  signal?: AbortSignal
  maxWaitMs?: number
  timeoutMs?: number
}

interface StorePageDiscount {
  discount_end_date?: unknown
}

interface StorePagePurchaseOption {
  active_discounts?: StorePageDiscount[] | null
}

interface StorePageItem {
  id?: unknown
  appid?: unknown
  best_purchase_option?: StorePagePurchaseOption | null
  purchase_options?: StorePagePurchaseOption[] | null
}

interface StorePageProps {
  rgPayloads?: Array<{ rgStoreItems?: StorePageItem[] | null }> | null
}

export function buildStorePageUrl(appid: number, region: string, language: string): string {
  const params = new URLSearchParams({ cc: region, l: language })
  return `${env.STEAM_STORE_BASE_URL}/app/${appid}/?${params.toString()}`
}

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(quot|#34|#x22|apos|#39|#x27|amp|lt|gt);/gi, (entity) => {
    switch (entity.toLowerCase()) {
      case '&quot;':
      case '&#34;':
      case '&#x22;':
        return '"'
      case '&apos;':
      case '&#39;':
      case '&#x27;':
        return "'"
      case '&amp;':
        return '&'
      case '&lt;':
        return '<'
      case '&gt;':
        return '>'
      default:
        return entity
    }
  })
}

function timestampsFromDiscounts(discounts: unknown): number[] {
  if (!Array.isArray(discounts)) return []
  const timestamps: number[] = []
  for (const entry of discounts) {
    if (!entry || typeof entry !== 'object') continue
    const timestamp = asTimestampMs((entry as StorePageDiscount).discount_end_date)
    if (timestamp !== null) timestamps.push(timestamp)
  }
  return timestamps
}

function itemMatchesAppid(item: StorePageItem, appid: number | undefined): boolean {
  if (appid === undefined) return true
  return Number(item.appid) === appid || Number(item.id) === appid
}

/**
 * Steam's appdetails API does not include the discount deadline even when an app
 * is on sale. The store page embeds the purchase options (including
 * `best_purchase_option.active_discounts[].discount_end_date`) in a
 * `data-props` attribute whose JSON is HTML-entity encoded. Read the matching
 * item from that payload and fall back to a raw scan if the JSON shape changes.
 */
export function extractDiscountExpirationFromStorePage(
  html: string,
  appid?: number,
): number | null {
  const timestamps: number[] = []
  let parsedDiscountPayload = false

  for (const match of html.matchAll(/\bdata-props="([^"]*)"/g)) {
    const raw = match[1] ?? ''
    if (!raw.includes('discount_end_date')) continue
    let props: StorePageProps
    try {
      props = JSON.parse(decodeHtmlEntities(raw)) as StorePageProps
    } catch {
      continue
    }
    parsedDiscountPayload = true
    const payloads = Array.isArray(props?.rgPayloads) ? props.rgPayloads : []
    for (const payload of payloads) {
      const items = Array.isArray(payload?.rgStoreItems) ? payload.rgStoreItems : []
      for (const item of items) {
        if (!item || typeof item !== 'object' || !itemMatchesAppid(item, appid)) continue
        timestamps.push(...timestampsFromDiscounts(item.best_purchase_option?.active_discounts))
        const options = Array.isArray(item.purchase_options) ? item.purchase_options : []
        for (const option of options) {
          timestamps.push(...timestampsFromDiscounts(option?.active_discounts))
        }
      }
    }
  }

  if (timestamps.length > 0) return Math.max(...timestamps)
  if (parsedDiscountPayload) return null

  const fallback: number[] = []
  for (const match of html.matchAll(/discount_end_date(?:&quot;|"|\\")\s*:\s*(\d+)/g)) {
    const timestamp = asTimestampMs(match[1])
    if (timestamp !== null) fallback.push(timestamp)
  }
  return fallback.length > 0 ? Math.max(...fallback) : null
}

export async function fetchDiscountExpirationFromStorePage(
  appid: number,
  region: string,
  language: string,
  options: StorePageOptions = {},
): Promise<number | null> {
  const response = await fetchText(buildStorePageUrl(appid, region, language), {
    limiter: options.limiter,
    maxWaitMs: options.maxWaitMs ?? 5_000,
    signal: options.signal,
    timeoutMs: options.timeoutMs ?? 10_000,
    // Without the age-check cookies Steam bounces mature games between the app
    // page and /agecheck in a redirect loop for some regions.
    headers: { cookie: 'birthtime=28800; wants_mature_content=1' },
  })
  return extractDiscountExpirationFromStorePage(response.text, appid)
}
