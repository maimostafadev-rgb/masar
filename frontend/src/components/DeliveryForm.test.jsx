// اختبارات نموذج التسليم: رفض نوع/حجم صورة غلط قبل الإرسال، وإرسال
// الكود والصورة base64 بـPOST /deliver بس.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import DeliveryForm from './DeliveryForm'

const order = { _id: 'order-1', orderNumber: 'MSR-1', status: 'on_the_way' }

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('DeliveryForm', () => {
  it('rejects unsupported photo types before sending', () => {
    render(<DeliveryForm order={order} apiRequest={vi.fn()} />)
    const input = screen.getByLabelText(/صورة إثبات التسليم/)
    const gif = new File(['x'], 'proof.gif', { type: 'image/gif' })
    fireEvent.change(input, { target: { files: [gif] } })
    expect(screen.getByText(/نوع الصورة غير مدعوم/)).toBeTruthy()
  })

  it('posts code and base64 photo to the deliver endpoint', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:preview')
    URL.revokeObjectURL = vi.fn()
    const apiRequest = vi.fn(async () => ({ ...order, status: 'delivered' }))
    const onDelivered = vi.fn()
    render(
      <DeliveryForm order={order} apiRequest={apiRequest} onDelivered={onDelivered} />,
    )

    fireEvent.change(screen.getByLabelText(/كود التسليم/), {
      target: { value: '4821' },
    })
    const photo = new File(['fake-jpeg'], 'proof.jpg', { type: 'image/jpeg' })
    fireEvent.change(screen.getByLabelText(/صورة إثبات التسليم/), {
      target: { files: [photo] },
    })
    expect(screen.getByAltText(/معاينة صورة/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /تأكيد التسليم/ }))
    await waitFor(() => expect(apiRequest).toHaveBeenCalled())
    const [path, options] = apiRequest.mock.calls[0]
    expect(path).toBe('/api/orders/order-1/deliver')
    expect(options.method).toBe('POST')
    const body = JSON.parse(options.body)
    expect(body.code).toBe('4821')
    expect(body.photo.contentType).toBe('image/jpeg')
    expect(body.photo.dataBase64).toBeTruthy()
    expect(body.photo.dataBase64).not.toContain('data:')
    await waitFor(() => expect(onDelivered).toHaveBeenCalled())
  })
})
