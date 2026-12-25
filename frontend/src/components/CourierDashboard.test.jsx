// اختبارات واجهة المندوب بمحاكاة الشبكة وGPS: التوفر بيبعت الموقع دوريًا
// وبيقف عند إلغائه، والعد التنازلي للعرض ظاهر، ومراحل الطلب بتتقدم صح.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import CourierDashboard from './CourierDashboard'

const user = { role: 'courier', profile: { _id: 'courier-1', status: 'offline' } }

function mockApis() {
  const apiList = vi.fn(async (path) => {
    if (path.startsWith('/api/orders/available')) {
      return {
        ok: true,
        data: [{
          _id: 'offer-1',
          orderNumber: 'MSR-9',
          status: 'assigned',
          offerExpiresAt: new Date(Date.now() + 90000).toISOString(),
          merchant: { name: 'مطعم النور' },
          deliveryAddress: { street: 'شارع التحرير', area: 'وسط البلد' },
          totalCents: 25000,
        }],
        pagination: { page: 1, totalPages: 1, total: 1 },
      }
    }
    return {
      ok: true,
      data: [{
        _id: 'active-1',
        orderNumber: 'MSR-8',
        status: 'accepted',
        merchant: { name: 'مطعم النور' },
        customerDetails: { name: 'سارة', phone: '0100' },
        deliveryAddress: { street: 'شارع الجمهورية' },
        totalCents: 18000,
      }],
      pagination: { page: 1, totalPages: 1, total: 1 },
    }
  })
  const apiRequest = vi.fn(async () => ({}))
  return { apiList, apiRequest }
}

afterEach(() => {
  cleanup()
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: undefined,
  })
})

describe('CourierDashboard', () => {
  it('shows offer countdown, active order stage, and money in pounds', async () => {
    const { apiList, apiRequest } = mockApis()
    render(<CourierDashboard user={user} apiRequest={apiRequest} apiList={apiList} />)

    expect(await screen.findByText(/مهلة قبول العرض/)).toBeTruthy()
    expect(screen.getByText('250.00 ج.م')).toBeTruthy()
    expect(screen.getByRole('button', { name: /استلمت الطلب من المتجر/ })).toBeTruthy()
  })

  it('starts available from profile.status and shows server busy state after toggle', async () => {
    const { apiList, apiRequest } = mockApis()
    apiRequest.mockImplementation(async (path) => (
      path.includes('/availability') ? { data: { status: 'busy' } } : {}
    ))
    render(
      <CourierDashboard
        user={{ role: 'courier', profile: { _id: 'courier-1', status: 'available' } }}
        apiRequest={apiRequest}
        apiList={apiList}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: /إيقاف التوفر/ }))
    expect(await screen.findByText(/مشغول بطلب نشط/)).toBeTruthy()
    expect(screen.getByText('أنت غير متاح')).toBeTruthy()
  })

  it('does not claim location was sent before GPS succeeds', async () => {
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { watchPosition: () => 9, clearWatch: vi.fn() },
    })
    const { apiList, apiRequest } = mockApis()
    render(
      <CourierDashboard
        user={{ role: 'courier', profile: { _id: 'courier-1', status: 'available' } }}
        apiRequest={apiRequest}
        apiList={apiList}
      />,
    )
    expect(await screen.findByText(/لم يصل موقع حديث للخادم بعد/)).toBeTruthy()
  })

  it('advances accepted orders to picked_up via the status endpoint', async () => {
    const { apiList, apiRequest } = mockApis()
    render(<CourierDashboard user={user} apiRequest={apiRequest} apiList={apiList} />)

    fireEvent.click(await screen.findByRole('button', { name: /استلمت الطلب/ }))
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(
      '/api/orders/active-1/status',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ status: 'picked_up' }),
      }),
    ))
  })

  it('sends GPS while available and stops watching when turned off', async () => {
    const clearWatch = vi.fn()
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        watchPosition: (success) => {
          success({ coords: { longitude: 31.25, latitude: 30.05 } })
          return 7
        },
        clearWatch,
      },
    })
    const { apiList, apiRequest } = mockApis()
    // مفيش طلب نشط في هذا السيناريو عشان إيقاف التوفر يوقف الموقع فورًا.
    apiList.mockImplementation(async () => ({
      ok: true,
      data: [],
      pagination: { page: 1, totalPages: 1, total: 0 },
    }))
    render(<CourierDashboard user={user} apiRequest={apiRequest} apiList={apiList} />)

    fireEvent.click(await screen.findByRole('button', { name: 'أنا متاح' }))
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(
      '/api/couriers/me/availability',
      expect.objectContaining({ body: JSON.stringify({ available: true }) }),
    ))
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(
      '/api/couriers/me/location',
      expect.objectContaining({
        body: JSON.stringify({ coordinates: [31.25, 30.05] }),
      }),
    ))

    fireEvent.click(screen.getByRole('button', { name: /إيقاف التوفر/ }))
    await waitFor(() => expect(clearWatch).toHaveBeenCalledWith(7))
  })
})
