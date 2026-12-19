import { describe, expect, it } from 'vitest'
import {
  computeNextCheckAt,
  EARLY_RECHECK_MS,
  MAX_BACKOFF_MS,
  NEWS_INTERVAL_MS,
  COMING_SOON_INTERVAL_MS,
  SALE_INTERVAL_MS,
} from './policies'
import { deriveMonitorUpdate, type MonitorState } from './stateMachine'
import type { NormalizedApp } from '../steam/types'

const NOW = 1_800_000_000_000

function state(overrides: Partial<MonitorState> = {}): MonitorState {
  return {
    baselinePending: false,
    availability: 'available',
    everAvailable: true,
    releaseStatus: 'released',
    releaseDateText: '2020-12-10',
    currency: 'CNY',
    priceInitialRaw: 29800,
    priceFinalRaw: 29800,
    priceInitialFormatted: 'CNY 298.00',
    priceFinalFormatted: '¥ 298.00',
    discountPercent: 0,
    isFree: false,
    priceUnavailable: false,
    saleStartedAt: null,
    discountExpiresAt: null,
    unavailableSince: null,
    delistedNotifiedAt: null,
    delistingWarningAt: null,
    consecutiveUnavailable: 0,
    ...overrides,
  }
}

function app(overrides: Partial<NormalizedApp> = {}): NormalizedApp {
  return {
    appid: 1091500,
    kind: 'game',
    name: 'Cyberpunk 2077',
    isFree: false,
    release: { comingSoon: false, dateText: '2020-12-10' },
    price: {
      currency: 'CNY',
      initialRaw: 29800,
      finalRaw: 29800,
      discountPercent: 0,
      initialFormatted: 'CNY 298.00',
      finalFormatted: '¥ 298.00',
      discountExpiresAt: null,
    },
    dlcIds: [],
    fullgame: null,
    headerImage: null,
    shortDescription: null,
    ...overrides,
  }
}

function discountApp(
  percent: number,
  finalRaw = 29800 - Math.round((29800 * percent) / 100),
  discountExpiresAt: number | null = null,
) {
  return app({
    price: {
      currency: 'CNY',
      initialRaw: 29800,
      finalRaw,
      discountPercent: percent,
      initialFormatted: 'CNY 298.00',
      finalFormatted: `¥ ${(finalRaw / 100).toFixed(2)}`,
      discountExpiresAt,
    },
  })
}

describe('deriveMonitorUpdate', () => {
  it('suppresses all events during baseline but still records sale anchor', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({ baselinePending: true, availability: 'unknown', everAvailable: false }),
      next: discountApp(50),
      unavailableConfirmed: false,
    })
    expect(result.events).toEqual([])
    expect(result.patch.saleStartedAt).toBe(NOW)
    expect(result.patch.discountPercent).toBe(50)
    expect(result.patch.baselinePending).toBe(false)
  })

  it('emits release when coming_soon flips to released', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({ releaseStatus: 'coming_soon', availability: 'available' }),
      next: app(),
      unavailableConfirmed: false,
    })
    expect(result.events.map((e) => e.type)).toEqual(['release'])
  })

  it('emits release_date when an exact release date is announced', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({ releaseStatus: 'coming_soon', releaseDateText: '即将推出' }),
      next: app({ release: { comingSoon: true, dateText: '2026 年 10 月 29 日' } }),
      unavailableConfirmed: false,
    })
    expect(result.events.map((e) => e.type)).toEqual(['release_date'])
    expect(result.events[0]?.payload.previousReleaseDateText).toBe('即将推出')
    expect(result.events[0]?.payload.releaseDateText).toBe('2026 年 10 月 29 日')
  })

  it('emits release_date when an exact release date changes', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({ releaseStatus: 'coming_soon', releaseDateText: '2026 年 10 月 29 日' }),
      next: app({ release: { comingSoon: true, dateText: '2026 年 11 月 5 日' } }),
      unavailableConfirmed: false,
    })
    expect(result.events.map((e) => e.type)).toEqual(['release_date'])
  })

  it('does not emit release_date for vague dates, unchanged dates or baselines', () => {
    const vague = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({ releaseStatus: 'coming_soon', releaseDateText: '2026' }),
      next: app({ release: { comingSoon: true, dateText: '2026 年 10 月' } }),
      unavailableConfirmed: false,
    })
    expect(vague.events).toEqual([])

    const unchanged = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({ releaseStatus: 'coming_soon', releaseDateText: '2026 年 10 月 29 日' }),
      next: app({ release: { comingSoon: true, dateText: '2026 年 10 月 29 日' } }),
      unavailableConfirmed: false,
    })
    expect(unchanged.events).toEqual([])

    const baseline = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({
        baselinePending: true,
        availability: 'unknown',
        everAvailable: false,
        releaseStatus: 'coming_soon',
        releaseDateText: null,
      }),
      next: app({ release: { comingSoon: true, dateText: '2026 年 10 月 29 日' } }),
      unavailableConfirmed: false,
    })
    expect(baseline.events).toEqual([])
  })

  it('does not emit release_date after the item has released', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({ releaseStatus: 'coming_soon', releaseDateText: '即将推出' }),
      next: app({ release: { comingSoon: false, dateText: '2026 年 10 月 29 日' } }),
      unavailableConfirmed: false,
    })
    expect(result.events.map((e) => e.type)).toEqual(['release'])
  })

  it('emits sale_start when discount crosses the threshold', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state(),
      next: discountApp(30),
      unavailableConfirmed: false,
    })
    expect(result.events.map((e) => e.type)).toEqual(['sale_start'])
    expect(result.events[0]?.dedupeKey).toBe(`sale_start:1:${NOW}`)
    expect(result.patch.saleStartedAt).toBe(NOW)
  })

  it('does not emit sale_start below the threshold', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state(),
      next: discountApp(10),
      unavailableConfirmed: false,
    })
    expect(result.events).toEqual([])
    expect(result.patch.saleStartedAt).toBe(NOW)
  })

  it('emits sale_change when the discount changes within a sale', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW + 1000,
      threshold: 20,
      prev: state({ discountPercent: 30, priceFinalRaw: 20860, saleStartedAt: NOW }),
      next: discountApp(40),
      unavailableConfirmed: false,
    })
    expect(result.events.map((e) => e.type)).toEqual(['sale_change'])
    expect(result.patch.saleStartedAt).toBe(NOW)
  })

  it('emits sale_change when crossing the threshold mid-sale', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW + 1000,
      threshold: 50,
      prev: state({ discountPercent: 30, priceFinalRaw: 20860, saleStartedAt: NOW }),
      next: discountApp(60),
      unavailableConfirmed: false,
    })
    expect(result.events.map((e) => e.type)).toEqual(['sale_change'])
  })

  it('tracks the discount expiration and includes it in sale events', () => {
    const expiresAt = NOW + 86_400_000
    const started = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state(),
      next: discountApp(30, undefined, expiresAt),
      unavailableConfirmed: false,
    })
    expect(started.patch.discountExpiresAt).toBe(expiresAt)
    expect(started.events[0]?.payload.discountExpiresAt).toBe(expiresAt)

    const changed = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW + 1000,
      threshold: 20,
      prev: state({
        discountPercent: 30,
        priceFinalRaw: 20860,
        saleStartedAt: NOW,
        discountExpiresAt: expiresAt,
      }),
      next: discountApp(40, undefined, expiresAt + 3600_000),
      unavailableConfirmed: false,
    })
    expect(changed.events.map((e) => e.type)).toEqual(['sale_change'])
    expect(changed.events[0]?.payload.discountExpiresAt).toBe(expiresAt + 3600_000)
    expect(changed.patch.discountExpiresAt).toBe(expiresAt + 3600_000)
  })

  it('clears the discount expiration when the sale ends', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW + 1000,
      threshold: 20,
      prev: state({
        discountPercent: 30,
        priceFinalRaw: 20860,
        saleStartedAt: NOW,
        discountExpiresAt: NOW + 60_000,
      }),
      next: app(),
      unavailableConfirmed: false,
    })
    expect(result.events.map((e) => e.type)).toEqual(['sale_end'])
    expect(result.events[0]?.payload.previousDiscountExpiresAt).toBe(NOW + 60_000)
    expect(result.patch.discountExpiresAt).toBeNull()
  })

  it('emits sale_end only for a tracked qualifying sale', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW + 1000,
      threshold: 20,
      prev: state({ discountPercent: 30, priceFinalRaw: 20860, saleStartedAt: NOW }),
      next: app(),
      unavailableConfirmed: false,
    })
    expect(result.events.map((e) => e.type)).toEqual(['sale_end'])
    expect(result.patch.saleStartedAt).toBeNull()
  })

  it('does not emit sale_end for a below-threshold sale', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW + 1000,
      threshold: 50,
      prev: state({ discountPercent: 30, priceFinalRaw: 20860, saleStartedAt: NOW }),
      next: app(),
      unavailableConfirmed: false,
    })
    expect(result.events).toEqual([])
  })

  it('emits price_change when the base price changes outside a sale', () => {
    const next = app({
      price: {
        currency: 'CNY',
        initialRaw: 26800,
        finalRaw: 26800,
        discountPercent: 0,
        initialFormatted: 'CNY 268.00',
        finalFormatted: '¥ 268.00',
        discountExpiresAt: null,
      },
    })
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state(),
      next,
      unavailableConfirmed: false,
    })
    expect(result.events.map((e) => e.type)).toEqual(['price_change'])
  })

  // Steam keeps answering for apps that can no longer be bought but omits
  // price_overview, so a delisted app must not look like it lost its price.
  function priceLessApp() {
    return app({
      appid: 929140,
      name: 'Tank Royale',
      price: null,
      priceState: { status: 'unavailable', reason: 'not_sold' },
    })
  }

  it('keeps the last known price and emits nothing when a listed app loses its price', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({
        priceInitialRaw: 3700,
        priceFinalRaw: 3700,
        priceInitialFormatted: 'CNY 37.00',
        priceFinalFormatted: '¥ 37.00',
      }),
      next: priceLessApp(),
      unavailableConfirmed: false,
    })
    expect(result.events).toEqual([])
    expect(result.patch.availability).toBe('available')
    expect(result.patch.priceUnavailable).toBe(true)
    expect(result.patch.priceInitialRaw).toBe(3700)
    expect(result.patch.priceInitialFormatted).toBe('CNY 37.00')
    expect(result.patch.priceFinalFormatted).toBe('¥ 37.00')
  })

  it('does not end an active sale just because the price disappeared', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({
        discountPercent: 50,
        priceFinalRaw: 14900,
        priceFinalFormatted: '¥ 149.00',
        saleStartedAt: NOW - 60_000,
      }),
      next: priceLessApp(),
      unavailableConfirmed: false,
    })
    expect(result.events).toEqual([])
    expect(result.patch.discountPercent).toBe(50)
    expect(result.patch.saleStartedAt).toBe(NOW - 60_000)
  })

  it('records a first-seen price-less app as listed without a price', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({
        baselinePending: true,
        availability: 'unknown',
        everAvailable: false,
        currency: null,
        priceInitialRaw: null,
        priceFinalRaw: null,
        priceInitialFormatted: null,
        priceFinalFormatted: null,
      }),
      next: priceLessApp(),
      unavailableConfirmed: false,
    })
    expect(result.events).toEqual([])
    expect(result.patch.baselinePending).toBe(false)
    expect(result.patch.priceUnavailable).toBe(true)
    expect(result.patch.priceInitialRaw).toBeNull()
  })

  it('still reports a release when the game launched without a price', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({
        releaseStatus: 'coming_soon',
        releaseDateText: '2026-11-11',
        availability: 'unknown',
        everAvailable: false,
        priceInitialRaw: null,
        priceFinalRaw: null,
        priceInitialFormatted: null,
        priceFinalFormatted: null,
      }),
      next: priceLessApp(),
      unavailableConfirmed: false,
    })
    expect(result.events.map((e) => e.type)).toEqual(['release'])
    expect(result.patch.releaseStatus).toBe('released')
    expect(result.patch.priceUnavailable).toBe(true)
  })

  it('clears the price-less flag once a price is readable again', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({
        priceUnavailable: true,
        priceInitialRaw: 3700,
        priceFinalRaw: 3700,
        priceInitialFormatted: 'CNY 37.00',
        priceFinalFormatted: '¥ 37.00',
      }),
      next: app({
        price: {
          currency: 'CNY',
          initialRaw: 4500,
          finalRaw: 4500,
          discountPercent: 0,
          initialFormatted: 'CNY 45.00',
          finalFormatted: '¥ 45.00',
          discountExpiresAt: null,
        },
      }),
      unavailableConfirmed: false,
    })
    expect(result.events.map((e) => e.type)).toEqual(['price_change'])
    expect(result.events[0]?.payload.oldPriceInitialFormatted).toBe('CNY 37.00')
    expect(result.patch.priceUnavailable).toBe(false)
  })

  it('reports the previous price when a delisted item returns with a new one', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({
        availability: 'unavailable',
        unavailableSince: NOW - 3_600_000,
        consecutiveUnavailable: 2,
        priceInitialRaw: 3700,
        priceFinalRaw: 3700,
        priceInitialFormatted: 'CNY 37.00',
        priceFinalFormatted: '¥ 37.00',
      }),
      next: app(),
      unavailableConfirmed: false,
    })
    expect(result.events.map((e) => e.type)).toEqual(['restored'])
    expect(result.events[0]?.payload.previousPriceFinalFormatted).toBe('¥ 37.00')
  })

  it('marks the first failed check without an event', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state(),
      next: null,
      unavailableConfirmed: false,
    })
    expect(result.events).toEqual([])
    expect(result.patch.availability).toBe('unavailable')
    expect(result.patch.unavailableSince).toBe(NOW)
    expect(result.patch.consecutiveUnavailable).toBe(1)
  })

  it('emits delisted on the second consecutive failure when previously available', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({ availability: 'unavailable', unavailableSince: NOW - 600_000, consecutiveUnavailable: 1 }),
      next: null,
      unavailableConfirmed: true,
    })
    expect(result.events.map((e) => e.type)).toEqual(['delisted'])
    expect(result.patch.delistedNotifiedAt).toBe(NOW)
  })

  it('does not emit delisted when the item was never available', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({
        availability: 'unavailable',
        everAvailable: false,
        unavailableSince: NOW - 600_000,
        consecutiveUnavailable: 1,
      }),
      next: null,
      unavailableConfirmed: true,
    })
    expect(result.events).toEqual([])
  })

  it('emits restored when an unavailable item becomes available again', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({
        availability: 'unavailable',
        unavailableSince: NOW - 3_600_000,
        consecutiveUnavailable: 2,
        delistedNotifiedAt: NOW - 3_000_000,
      }),
      next: app(),
      unavailableConfirmed: false,
    })
    expect(result.events.map((e) => e.type)).toEqual(['restored'])
    expect(result.patch.delistedNotifiedAt).toBeNull()
    expect(result.patch.unavailableSince).toBeNull()
  })

  it('keeps a delisting warning during routine available checks', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({ delistingWarningAt: NOW - 60_000 }),
      next: app(),
      unavailableConfirmed: false,
    })
    expect(result.patch.delistingWarningAt).toBe(NOW - 60_000)
  })

  it('clears the delisting warning when an unavailable item is restored', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({
        availability: 'unavailable',
        unavailableSince: NOW - 3_600_000,
        consecutiveUnavailable: 2,
        delistingWarningAt: NOW - 7_200_000,
      }),
      next: app(),
      unavailableConfirmed: false,
    })
    expect(result.patch.delistingWarningAt).toBeNull()
  })

  it('treats the first ever successful check as restored for forced adds', () => {
    const result = deriveMonitorUpdate({
      monitorId: 1,
      now: NOW,
      threshold: 20,
      prev: state({
        availability: 'unknown',
        everAvailable: false,
        currency: null,
        priceInitialRaw: null,
        priceFinalRaw: null,
        priceInitialFormatted: null,
        priceFinalFormatted: null,
      }),
      next: app(),
      unavailableConfirmed: false,
    })
    expect(result.events.map((e) => e.type)).toEqual(['restored'])
  })
})

describe('computeNextCheckAt', () => {
  const base = {
    consecutiveFailures: 0,
    availability: 'available',
    consecutiveUnavailable: 0,
    releaseStatus: 'released',
    discountPercent: 0,
  }

  it('uses the user poll interval within limits', () => {
    const next = computeNextCheckAt(base, 3600, NOW, () => 0.5)
    expect(next).toBe(NOW + 3600_000)
  })

  it('rechecks unavailable items after 10 minutes on the first failure', () => {
    const next = computeNextCheckAt(
      { ...base, availability: 'unavailable', consecutiveUnavailable: 1 },
      3600,
      NOW,
      () => 0.5,
    )
    expect(next).toBe(NOW + EARLY_RECHECK_MS)
  })

  it('backs off exponentially with failures', () => {
    const next = computeNextCheckAt(
      { ...base, consecutiveFailures: 3 },
      3600,
      NOW,
      () => 0.5,
    )
    expect(next - NOW).toBe(240_000)
  })

  it('caps failure backoff at six hours', () => {
    const next = computeNextCheckAt(
      { ...base, consecutiveFailures: 40 },
      3600,
      NOW,
      () => 0.5,
    )
    expect(next - NOW).toBeLessThanOrEqual(MAX_BACKOFF_MS * 1.2)
  })

  it('polls coming soon and sale items more aggressively', () => {
    expect(
      computeNextCheckAt({ ...base, releaseStatus: 'coming_soon' }, 3600, NOW, () => 0.5) - NOW,
    ).toBe(COMING_SOON_INTERVAL_MS)
    expect(
      computeNextCheckAt({ ...base, discountPercent: 30 }, 3600, NOW, () => 0.5) - NOW,
    ).toBe(SALE_INTERVAL_MS)
  })

  it('rechecks shortly after a known discount expiration', () => {
    const expiresAt = NOW + 5 * 60_000
    const next = computeNextCheckAt(
      { ...base, discountPercent: 30, discountExpiresAt: expiresAt },
      3600,
      NOW,
      () => 0.5,
    )
    expect(next).toBe(expiresAt + 60_000)
  })

  it('keeps news interval at six hours', () => {
    expect(NEWS_INTERVAL_MS).toBe(6 * 60 * 60_000)
  })
})
