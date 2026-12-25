// اختبارات أدوات الطلبات: الفلوس بالقروش، شكل القوائم، العد التنازلي،
// صورة التسليم، وأسبوع الكشف. كلها من غير شبكة أو باك إند حقيقي.
import { describe, expect, it } from 'vitest'
import {
  createIdempotencyKey,
  dataUrlToBase64,
  formatCents,
  formatCountdown,
  isStaleLocation,
  isoWeekString,
  merchantOrderErrorMessage,
  normalizeListResponse,
  offerSecondsLeft,
  orderDisplayNumber,
  orderTotalLabel,
  validateDeliveryPhoto,
} from './orders'

describe('money helpers', () => {
  it('formats cents as pounds and prefers cents over plain totals', () => {
    expect(formatCents(12345)).toBe('123.45 ج.م')
    expect(orderTotalLabel({ totalCents: 5000, total: 999 })).toBe('50.00 ج.م')
    expect(orderTotalLabel({ total: 42.5 })).toBe('42.50 ج.م')
    expect(orderTotalLabel({})).toBe('—')
  })
})

describe('normalizeListResponse', () => {
  it('accepts data array with sibling pagination', () => {
    const result = normalizeListResponse({
      ok: true,
      data: [{ _id: '1' }],
      pagination: { page: 1, totalPages: 3 },
    })
    expect(result.items).toHaveLength(1)
    expect(result.pagination.totalPages).toBe(3)
  })

  it('accepts nested data.data and plain arrays', () => {
    expect(normalizeListResponse({ data: { data: [1, 2], pagination: { page: 2 } } }).items)
      .toEqual([1, 2])
    expect(normalizeListResponse({ data: [] }).pagination).toBeNull()
    expect(normalizeListResponse(null).items).toEqual([])
  })
})

describe('offer countdown and stale location', () => {
  it('counts down to zero and never below', () => {
    const now = Date.parse('2026-12-24T20:00:00Z')
    expect(offerSecondsLeft('2026-12-24T20:01:30Z', now)).toBe(90)
    expect(offerSecondsLeft('2026-12-24T19:59:00Z', now)).toBe(0)
    expect(offerSecondsLeft(null, now)).toBeNull()
    expect(formatCountdown(90)).toBe('1:30')
    expect(formatCountdown(9)).toBe('9 ثانية')
  })

  it('marks old courier locations as stale', () => {
    const now = Date.parse('2026-12-24T20:10:00Z')
    expect(isStaleLocation('2026-12-24T20:09:30Z', now)).toBe(false)
    expect(isStaleLocation('2026-12-24T20:00:00Z', now)).toBe(true)
    expect(isStaleLocation(null, now)).toBe(false)
  })
})

describe('delivery photo validation', () => {
  it('accepts jpeg/png/webp up to 5MB only', () => {
    expect(validateDeliveryPhoto({ type: 'image/jpeg', size: 1024 })).toBe('')
    expect(validateDeliveryPhoto({ type: 'image/gif', size: 1024 })).toMatch(/غير مدعوم/)
    expect(validateDeliveryPhoto({ type: 'image/png', size: 6 * 1024 * 1024 }))
      .toMatch(/5 ميجابايت/)
    expect(validateDeliveryPhoto(null)).toMatch(/اختر صورة/)
  })

  it('strips the data URL prefix', () => {
    expect(dataUrlToBase64('data:image/jpeg;base64,QUJD')).toBe('QUJD')
  })
})

describe('misc helpers', () => {
  it('builds display numbers and idempotency keys', () => {
    expect(orderDisplayNumber({ orderNumber: 'MSR-100' })).toBe('MSR-100')
    expect(orderDisplayNumber({ _id: 'abcdef123456' })).toBe('#123456')
    expect(createIdempotencyKey(() => 'fixed-uuid')).toBe('fixed-uuid')
    expect(createIdempotencyKey()).toBeTruthy()
  })

  it('formats ISO weeks', () => {
    expect(isoWeekString(new Date(2026, 0, 1))).toBe('2026-W01')
    expect(isoWeekString(new Date(2026, 11, 24))).toBe('2026-W52')
  })
})


describe('merchant order error messages', () => {
  it('translates routing configuration errors to actionable Arabic', () => {
    expect(merchantOrderErrorMessage({
      code: 'ROUTING_BUDGET_NOT_CONFIGURED',
      message: 'Road routing is disabled',
      status: 503,
    })).toMatch(/DELIVERY_PRICING_MODE=demo/)
    expect(merchantOrderErrorMessage({
      message: 'Internal server error',
      status: 500,
    })).toMatch(/خطأ في السيرفر/)
  })
})
