import { describe, expect, it } from 'vitest'
import { extractDiscountExpirationFromStorePage } from './storePage'

function pageWithProps(props: unknown): string {
  const encoded = JSON.stringify(props)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
  return `<!DOCTYPE html><html><body><div data-featuretarget="apppage-store-browse-cache" data-props="${encoded}"></div></body></html>`
}

describe('extractDiscountExpirationFromStorePage', () => {
  it('reads discount_end_date for the matching app from the HTML-encoded data-props payload', () => {
    const html = pageWithProps({
      rgPayloads: [
        {
          rgStoreItems: [
            {
              id: 1086940,
              appid: 1086940,
              best_purchase_option: {
                active_discounts: [
                  {
                    discount_amount: '9380',
                    discount_description: '#discount_desc_preset_special',
                    discount_end_date: 1_799_085_600,
                    master_sub_appid: null,
                  },
                ],
              },
            },
          ],
        },
      ],
    })
    expect(extractDiscountExpirationFromStorePage(html, 1086940)).toBe(1_799_085_600_000)
  })

  it('finds the discount in purchase_options when the best option has none', () => {
    const html = pageWithProps({
      rgPayloads: [
        {
          rgStoreItems: [
            {
              id: 2138330,
              appid: 2138330,
              best_purchase_option: { active_discounts: [] },
              purchase_options: [
                { active_discounts: [{ discount_end_date: 1_799_111_111 }] },
                { active_discounts: [{ discount_end_date: 1_799_085_600 }] },
              ],
            },
          ],
        },
      ],
    })
    expect(extractDiscountExpirationFromStorePage(html, 2138330)).toBe(1_799_111_111_000)
  })

  it('ignores discounts that belong to a different app', () => {
    const html = pageWithProps({
      rgPayloads: [
        {
          rgStoreItems: [
            {
              id: 999,
              appid: 999,
              best_purchase_option: {
                active_discounts: [{ discount_end_date: 1_799_085_600 }],
              },
            },
          ],
        },
      ],
    })
    expect(extractDiscountExpirationFromStorePage(html, 1086940)).toBeNull()
  })

  it('returns null when the page has no matching discount', () => {
    const html = pageWithProps({
      rgPayloads: [
        {
          rgStoreItems: [
            {
              id: 730,
              appid: 730,
              best_purchase_option: { active_discounts: [] },
            },
          ],
        },
      ],
    })
    expect(extractDiscountExpirationFromStorePage(html, 730)).toBeNull()
  })

  it('falls back to scanning the raw HTML when the payload is not valid JSON', () => {
    const html = '<div data-props="{not-json discount_end_date&quot;:1799085600}"></div>'
    expect(extractDiscountExpirationFromStorePage(html, 1)).toBe(1_799_085_600_000)
  })
})
