// اختبار كشف الحساب: الحقول المالية لازم تظهر بالعربي وبالجنيه،
// مش بأسماء الحقول الإنجليزية الخام اللي راجعة من الباك إند.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import StatementPanel from './StatementPanel'

afterEach(cleanup)

describe('StatementPanel', () => {
  it('shows merchant statement fields with Arabic labels and pounds', async () => {
    const buildPath = vi.fn(async () => ({
      ordersCount: 2,
      grossSalesCents: 20000,
      deliveryFeeCents: 7000,
      commissionCents: 2000,
      merchantDueCents: 18000,
      settledCents: 5000,
      outstandingCents: 13000,
      entries: [],
    }))

    render(
      <StatementPanel
        title="كشف حساب الأسبوع"
        periodType="week"
        buildPath={buildPath}
      />,
    )

    expect(await screen.findByText('إجمالي المبيعات')).toBeTruthy()
    expect(screen.getByText('200.00 ج.م')).toBeTruthy()
    expect(screen.getByText('رسوم التوصيل')).toBeTruthy()
    expect(screen.getByText('المستحق للتاجر')).toBeTruthy()
    expect(screen.getByText('المتبقي للتسوية')).toBeTruthy()
    expect(screen.queryByText('grossSalesCents')).toBeNull()
    expect(screen.queryByText('merchantDueCents')).toBeNull()
  })
})
