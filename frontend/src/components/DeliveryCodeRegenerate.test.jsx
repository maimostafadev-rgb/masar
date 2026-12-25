// اختبارات زر إعادة توليد كود التسليم: تأكيد قبل التنفيذ، عرض الكود
// الجديد مرة واحدة مع نسخ، وخطأ عربي جنب الزر، وإخفاءه للطلبات المقفولة.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import DeliveryCodeRegenerate from './DeliveryCodeRegenerate'

const activeOrder = { _id: 'order-1', orderNumber: 'MSR-TEST-1', status: 'on_the_way' }

describe('DeliveryCodeRegenerate', () => {
  it('confirms first, then shows the new code once with copy', async () => {
    const apiRequest = vi.fn(async () => ({ deliveryCode: '654321' }))
    const writeText = vi.fn(async () => {})
    Object.assign(navigator, { clipboard: { writeText } })
    render(<DeliveryCodeRegenerate order={activeOrder} apiRequest={apiRequest} />)

    fireEvent.click(screen.getByRole('button', { name: 'إعادة توليد كود التسليم' }))
    expect(screen.getByText(/الكود القديم هيبطل فورًا/)).toBeTruthy()
    expect(apiRequest).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'أيوه، ولّد كود جديد' }))
    await waitFor(() => expect(screen.getByText('654321')).toBeTruthy())
    expect(apiRequest).toHaveBeenCalledWith(
      '/api/orders/order-1/delivery-code/regenerate',
      { method: 'POST', body: JSON.stringify({}) },
    )
    expect(screen.getByText(/بيظهر مرة واحدة/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'نسخ الكود' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('654321'))
    expect(screen.getByRole('button', { name: 'اتنسخ ✓' })).toBeTruthy()
  })

  it('shows an Arabic error beside the button when regeneration fails', async () => {
    const error = new Error('closed')
    error.status = 409
    error.code = 'DELIVERY_CODE_ORDER_CLOSED'
    const apiRequest = vi.fn(async () => { throw error })
    render(<DeliveryCodeRegenerate order={activeOrder} apiRequest={apiRequest} />)

    fireEvent.click(screen.getByRole('button', { name: 'إعادة توليد كود التسليم' }))
    fireEvent.click(screen.getByRole('button', { name: 'أيوه، ولّد كود جديد' }))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/اتقفل خلاص/))
  })

  it('renders nothing for delivered or cancelled orders', () => {
    const apiRequest = vi.fn()
    const { container, rerender } = render(
      <DeliveryCodeRegenerate order={{ ...activeOrder, status: 'delivered' }} apiRequest={apiRequest} />,
    )
    expect(container.firstChild).toBeNull()
    rerender(
      <DeliveryCodeRegenerate order={{ ...activeOrder, status: 'cancelled' }} apiRequest={apiRequest} />,
    )
    expect(container.firstChild).toBeNull()
  })
})
