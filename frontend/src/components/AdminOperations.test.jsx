// اختبارات غرفة العمليات بمحاكاة الشبكة والخريطة: الملخص، الفلاتر،
// إعادة الإسناد، والإلغاء الإداري بسبب موثق.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('react-leaflet', async () => {
  const React = await import('react')
  return {
    MapContainer: ({ children }) => React.createElement('div', { 'data-testid': 'map' }, children),
    Marker: ({ children }) => React.createElement('div', { 'data-testid': 'marker' }, children),
    Popup: ({ children }) => React.createElement('div', null, children),
    TileLayer: () => null,
    useMap: () => ({ fitBounds: vi.fn(), setView: vi.fn() }),
  }
})

import AdminOperations from './AdminOperations'

function mockApis() {
  const apiRequest = vi.fn(async (path) => (
    path.includes('summary')
      ? {
        activeOrders: 5,
        delayed: 2,
        unassigned: 1,
        byStatus: { searching_courier: 1, accepted: 2, on_the_way: 2 },
        couriers: { available: 3, busy: 2 },
      }
      : {}
  ))
  const apiList = vi.fn(async () => ({
    ok: true,
    data: [{
      _id: 'order-1',
      orderNumber: 'MSR-1',
      status: 'searching_courier',
      merchant: { name: 'مطعم النور' },
      customerDetails: { name: 'سارة' },
      deliveryAddress: { street: 'شارع التحرير' },
      customerLocation: { coordinates: [31.25, 30.05] },
      totalCents: 20000,
    }],
    pagination: { page: 1, totalPages: 1, total: 1 },
  }))
  return { apiRequest, apiList }
}

afterEach(cleanup)

describe('AdminOperations', () => {
  it('shows summary cards and order markers', async () => {
    const { apiRequest, apiList } = mockApis()
    render(<AdminOperations apiRequest={apiRequest} apiList={apiList} />)
    expect(await screen.findByText('طلبات متأخرة')).toBeTruthy()
    expect(screen.getByText('توزيع الطلبات حسب الحالة')).toBeTruthy()
    expect(screen.getAllByText('جارٍ البحث عن مندوب').length).toBeGreaterThan(0)
    expect(screen.getByTestId('marker')).toBeTruthy()
    expect(screen.getAllByText(/MSR-1/).length).toBeGreaterThan(0)
  })

  it('sends delayed/unassigned filters to the admin orders endpoint', async () => {
    const { apiRequest, apiList } = mockApis()
    render(<AdminOperations apiRequest={apiRequest} apiList={apiList} />)
    await screen.findByText('طلبات متأخرة')

    fireEvent.click(screen.getByLabelText(/المتأخرة فقط/))
    fireEvent.click(screen.getByLabelText(/بدون مندوب فقط/))
    await waitFor(() => {
      const lastCall = apiList.mock.calls.at(-1)[0]
      expect(lastCall).toContain('delayed=true')
      expect(lastCall).toContain('unassigned=true')
    })
  })

  it('reassigns automatically and requires a cancel reason', async () => {
    const { apiRequest, apiList } = mockApis()
    render(<AdminOperations apiRequest={apiRequest} apiList={apiList} />)
    await screen.findByText('طلبات متأخرة')

    fireEvent.click(screen.getByRole('button', { name: /إلغاء إداري/ }))
    expect(await screen.findByText(/اكتب سبب الإلغاء/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /إعادة إسناد/ }))
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(
      '/api/admin/orders/order-1/reassign',
      expect.objectContaining({ method: 'POST', body: '{}' }),
    ))

    fireEvent.change(screen.getByLabelText(/سبب إلغاء/), {
      target: { value: 'العميل ألغى بالهاتف' },
    })
    fireEvent.click(screen.getByRole('button', { name: /إلغاء إداري/ }))
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(
      '/api/admin/orders/order-1/cancel',
      expect.objectContaining({
        body: JSON.stringify({ reason: 'العميل ألغى بالهاتف' }),
      }),
    ))
  })
})
