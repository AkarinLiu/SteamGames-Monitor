import type { NormalizedApp, NormalizedPrice, PriceState } from './types'

type Json = Record<string, unknown>

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) {
    return Number(value)
  }
  return null
}

/**
 * Steam timestamps are normally Unix seconds, but a few responses / proxies
 * expose milliseconds or an ISO string. Normalize all of them to epoch ms.
 */
export function asTimestampMs(value: unknown): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null
    return Math.trunc(value >= 1_000_000_000_000 ? value : value * 1000)
  }
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value)
    if (Number.isFinite(numeric)) return asTimestampMs(numeric)
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

/**
 * Different Steam responses put the discount deadline in different places:
 * recent appdetails responses use `price_overview.discount_expiration`, while
 * cached/older payloads may expose it at the data root or on package options.
 */
function findDiscountExpiresAt(data: Json, priceRaw: Json | null): number | null {
  const candidates: unknown[] = []
  const pushTimestamp = (source: Json | null): void => {
    if (!source) return
    candidates.push(
      source.discount_expiration,
      source.discount_expiration_utc,
      source.sale_end,
      source.sale_end_at,
    )
  }
  pushTimestamp(priceRaw)
  pushTimestamp(data)

  const groups = Array.isArray(data.package_groups) ? data.package_groups : []
  for (const group of groups) {
    if (!group || typeof group !== 'object') continue
    const subs = (group as Json).subs
    if (!Array.isArray(subs)) continue
    for (const sub of subs) {
      if (!sub || typeof sub !== 'object') continue
      const entry = sub as Json
      pushTimestamp(entry)
      if (entry.price && typeof entry.price === 'object') {
        pushTimestamp(entry.price as Json)
      }
    }
  }

  for (const candidate of candidates) {
    const timestamp = asTimestampMs(candidate)
    if (timestamp !== null) return timestamp
  }
  return null
}

function normalizePrice(raw: unknown): NormalizedPrice | null {
  if (!raw || typeof raw !== 'object') return null
  const price = raw as Json
  const currency = asString(price.currency)
  const initialRaw = asNumber(price.initial)
  const finalRaw = asNumber(price.final)
  if (!currency || initialRaw === null || finalRaw === null) return null
  const discountPercent = Math.max(0, Math.min(100, Math.round(asNumber(price.discount_percent) ?? 0)))
  const fallbackFormatted = (value: number) => `${currency} ${(value / 100).toFixed(2)}`
  return {
    currency,
    initialRaw,
    finalRaw,
    discountPercent,
    initialFormatted: asString(price.initial_formatted) ?? fallbackFormatted(initialRaw),
    finalFormatted: asString(price.final_formatted) ?? fallbackFormatted(finalRaw),
    discountExpiresAt: null,
  }
}

/**
 * Decides what the store response says about the price.
 *
 * Steam keeps answering `success: true` for apps that can no longer be bought, it
 * just omits `price_overview`. Only some of those apps are still free or still
 * waiting for release, so every other combination means the price is unavailable.
 */
function normalizePriceState(data: Json, price: NormalizedPrice | null): PriceState {
  if (price) return { status: 'priced', price }
  if (data.is_free === true) return { status: 'free' }
  if (data.price_overview !== undefined && data.price_overview !== null) {
    return { status: 'unknown' }
  }
  const release = data.release_date && typeof data.release_date === 'object'
    ? (data.release_date as Json)
    : null
  if (release?.coming_soon === true) return { status: 'unavailable', reason: 'not_on_sale_yet' }
  const packages = Array.isArray(data.packages) ? data.packages : []
  return { status: 'unavailable', reason: packages.length > 0 ? 'no_price' : 'not_sold' }
}

/**
 * Fills in `priceState` for apps that were normalized before the field existed
 * (stored in the Steam cache by an older build). A parsed price is authoritative;
 * without one the stored payload only proves the app was not free when it was
 * cached, which is what the previous code assumed.
 */
export function withPriceState(app: NormalizedApp): NormalizedApp {
  const withExpiration = (price: NormalizedPrice): NormalizedPrice =>
    price.discountExpiresAt === undefined ? { ...price, discountExpiresAt: null } : price

  if (app.priceState) {
    if (app.priceState.status !== 'priced') return app
    const price = withExpiration(app.priceState.price)
    return price === app.priceState.price
      ? app
      : { ...app, priceState: { ...app.priceState, price } }
  }
  // Apps cached by older builds carry no `priceState`; only `price` survives.
  return {
    ...app,
    priceState: app.price
      ? { status: 'priced', price: withExpiration(app.price) }
      : { status: 'unavailable', reason: 'not_sold' },
  }
}

function normalizeDlcIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return []
  const ids: number[] = []
  for (const item of raw) {
    const value = asNumber(item)
    if (value !== null && Number.isSafeInteger(value) && value > 0) ids.push(value)
  }
  return ids
}

export function normalizeAppDetails(appid: number, raw: unknown): NormalizedApp | null {
  if (!raw || typeof raw !== 'object') return null
  const data = raw as Json
  const type = asString(data.type)
  if (type !== 'game' && type !== 'dlc') return null

  const releaseRaw =
    data.release_date && typeof data.release_date === 'object'
      ? (data.release_date as Json)
      : null

  const fullgameRaw =
    data.fullgame && typeof data.fullgame === 'object' ? (data.fullgame as Json) : null
  const fullgameAppid = fullgameRaw ? asNumber(fullgameRaw.appid) : null
  const priceRaw =
    data.price_overview && typeof data.price_overview === 'object'
      ? (data.price_overview as Json)
      : null
  const price = normalizePrice(priceRaw)
  if (price && price.discountPercent > 0) {
    price.discountExpiresAt = findDiscountExpiresAt(data, priceRaw)
  }

  return {
    appid: asNumber(data.steam_appid) ?? appid,
    kind: type === 'dlc' ? 'dlc' : 'game',
    name: asString(data.name) ?? `App ${appid}`,
    isFree: data.is_free === true,
    release: {
      comingSoon: releaseRaw?.coming_soon === true,
      dateText: releaseRaw ? asString(releaseRaw.date) : null,
    },
    price,
    priceState: normalizePriceState(data, price),
    dlcIds: normalizeDlcIds(data.dlc),
    fullgame:
      fullgameAppid !== null && Number.isSafeInteger(fullgameAppid) && fullgameAppid > 0
        ? { appid: fullgameAppid, name: asString(fullgameRaw?.name) ?? `App ${fullgameAppid}` }
        : null,
    headerImage: asString(data.header_image),
    shortDescription: asString(data.short_description),
  }
}
