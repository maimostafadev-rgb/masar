import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import AdminAccounts from './AdminAccounts'

afterEach(cleanup)

describe('AdminAccounts', () => {
  it('creates a linked merchant account with the selected profile', async () => {
    const apiRequest = vi.fn(async (path) => {
      if (path === '/api/merchants') {
        return [{ _id: 'merchant-01', name: 'مطعم النور' }]
      }
      if (path === '/api/couriers') {
        return [{ _id: 'courier-01', name: 'أحمد' }]
      }
      return {}
    })

    render(<AdminAccounts apiRequest={apiRequest} />)
    await screen.findByText('مطعم النور')

    fireEvent.change(screen.getByLabelText('البريد الإلكتروني'), {
      target: { value: 'merchant@example.com' },
    })
    fireEvent.change(screen.getByLabelText('كلمة المرور'), {
      target: { value: 'secure-password-123' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'إنشاء الحساب' }))

    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(
      '/api/admin/accounts',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          role: 'merchant',
          profileId: 'merchant-01',
          email: 'merchant@example.com',
          password: 'secure-password-123',
        }),
      }),
    ))
  })
})
