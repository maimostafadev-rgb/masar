// اختبارات رحلة التاجر: خطأ حساب الرسوم يظهر جنب الأزرار بالعربي،
// وزر التأكيد ميتفعّلش غير بعد quote ناجح.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('./components/LocationPicker', () => ({
  default: ({ onChange }) => (
    <button type="button" onClick={() => onChange([31.3043787, 30.1215303])}>
      تحديد موقع تجريبي
    </button>
  ),
}))
vi.mock('./components/StatementPanel', () => ({
  default: () => null,
}))

import { MerchantDashboard } from './App'

const user = {
  role: 'merchant',
  profile: {
    _id: 'merchant-01',
    name: 'كشري وسط البلد',
    area: 'وسط البلد',
    products: [{ id: 'product-01', name: 'طبق كشري', price: 58 }],
  },
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }
}

function fillMerchantForm() {
  fireEvent.change(screen.getByLabelText(/الكمية من طبق كشري/), {
    target: { value: '2' },
  })
  fireEvent.change(screen.getByLabelText(/اسم العميل/), {
    target: { value: 'عميل تجريبي' },
  })
  fireEvent.change(screen.getByLabelText(/رقم الهاتف/), {
    target: { value: '01001234567' },
  })
  fireEvent.change(screen.getByLabelText(/المنطقة \/ الحي/), {
    target: { value: 'المطرية' },
  })
  fireEvent.change(screen.getByLabelText(/^الشارع/), {
    target: { value: 'شارع توفيق ريبات' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'تحديد موقع تجريبي' }))
}

beforeEach(() => {
  window.sessionStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('MerchantDashboard quote flow', () => {
  it('shows quote errors near the buttons and keeps confirm disabled', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (String(url).endsWith('/api/delivery-areas')) {
        return jsonResponse({ ok: true, data: { areas: ['المطرية'] } })
      }
      if (String(url).endsWith('/api/orders/quote')) {
        return jsonResponse({
          ok: false,
          code: 'ROUTING_BUDGET_NOT_CONFIGURED',
          error: 'Road routing is disabled until the OpenRouteService account budget is configured.',
        }, 503)
      }
      throw new Error(`Unexpected fetch ${url}`)
    }))

    render(<MerchantDashboard user={user} />)
    await screen.findByRole('option', { name: 'المطرية' })
    fillMerchantForm()

    const confirmButton = screen.getByRole('button', { name: /أكد الطلب/ })
    expect(confirmButton.disabled).toBe(true)
    expect(screen.getByText(/زر تأكيد الطلب هيتفعّل بعد/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'احسب رسوم التوصيل' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(/DELIVERY_PRICING_MODE=demo/)
    expect(alert.classList.contains('order-action-error')).toBe(true)
    expect(confirmButton.disabled).toBe(true)
  })

  it('enables confirm after a successful demo quote and creates the order', async () => {
    const fetchMock = vi.fn(async (url) => {
      if (String(url).endsWith('/api/delivery-areas')) {
        return jsonResponse({ ok: true, data: { areas: ['المطرية'] } })
      }
      if (String(url).endsWith('/api/orders/quote')) {
        return jsonResponse({
          ok: true,
          data: {
            deliveryFeeCents: 4500,
            deliveryFee: 45,
            distanceMeters: 3000,
            pricingMode: 'demo',
            quoteToken: 'signed-quote',
          },
        })
      }
      if (String(url).endsWith('/api/orders')) {
        return jsonResponse({
          ok: true,
          data: {
            _id: 'order-1',
            orderNumber: 'MSR-100',
            status: 'searching_courier',
            deliveryCode: '123456',
            trackingUrl: 'http://localhost:5173/track/test',
          },
        }, 201)
      }
      throw new Error(`Unexpected fetch ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<MerchantDashboard user={user} />)
    await screen.findByRole('option', { name: 'المطرية' })
    fillMerchantForm()
    fireEvent.click(screen.getByRole('button', { name: 'احسب رسوم التوصيل' }))

    expect(await screen.findByText(/حساب تجريبي محلي/)).toBeTruthy()
    const confirmButton = screen.getByRole('button', { name: /تأكيد الطلب/ })
    expect(confirmButton.disabled).toBe(false)

    fireEvent.click(confirmButton)
    await waitFor(() => expect(screen.getByText(/تم إنشاء الطلب MSR-100/)).toBeTruthy())
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/api/orders'))).toBe(true)
  })
})
