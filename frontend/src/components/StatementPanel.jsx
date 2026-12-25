// لوحة كشف حساب (تاجر أسبوعي أو مندوب يومي): بتطلب الكشف من الباك إند
// وتعرض الإجماليات والبنود زي ما رجعت، من غير ما تحسب فلوس في الواجهة —
// الحساب والاعتماد مسؤولية الباك إند، والواجهة للعرض بس.
// الحقول اللي آخرها Cents بتتعرض بالجنيه، وباقي الأرقام زي ما هي.
import { useCallback, useEffect, useState } from 'react'
import {
  formatCents,
  isoWeekString,
  orderDisplayNumber,
  statusLabel,
  todayDateString,
} from '../utils/orders'

const FIELD_LABELS = {
  ordersCount: 'عدد الطلبات',
  deliveredCount: 'طلبات تم توصيلها',
  cancelledCount: 'طلبات ملغية',
  itemsTotalCents: 'إجمالي المنتجات',
  grossSalesCents: 'إجمالي المبيعات',
  deliveryFeesCents: 'رسوم التوصيل',
  deliveryFeeCents: 'رسوم التوصيل',
  commissionCents: 'عمولة المنصة',
  courierEarningsCents: 'مستحقات المندوب',
  courierFeeCents: 'مستحقات المندوب',
  merchantEarningsCents: 'مستحقات التاجر',
  merchantDueCents: 'المستحق للتاجر',
  cashCollectedCents: 'الكاش المحصل',
  dueToPlatformCents: 'المستحق للمنصة',
  settledCents: 'تمت تسويته',
  outstandingCents: 'المتبقي للتسوية',
  netCents: 'الصافي المستحق',
  totalCents: 'الإجمالي',
  collectedCents: 'المحصل نقدًا',
  amountCents: 'المبلغ',
  balanceCents: 'الرصيد',
}

function summaryEntries(statement) {
  if (!statement || typeof statement !== 'object') return []
  const source = statement.summary && typeof statement.summary === 'object'
    ? statement.summary
    : statement
  return Object.entries(source)
    .filter(([key, value]) => (
      (key.endsWith('Cents') || key in FIELD_LABELS)
      && Number.isFinite(Number(value))
    ))
    .map(([key, value]) => ({
      key,
      label: FIELD_LABELS[key] || key,
      text: key.endsWith('Cents') ? formatCents(value) : String(value),
    }))
}

function statementRows(statement) {
  for (const key of ['orders', 'entries', 'items', 'days', 'rows']) {
    if (Array.isArray(statement?.[key])) return statement[key]
  }
  return []
}

export default function StatementPanel({ title, buildPath, periodType }) {
  const [period, setPeriod] = useState(() => (
    periodType === 'week' ? isoWeekString() : todayDateString()
  ))
  const [statement, setStatement] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async (value) => {
    if (!value) return
    setLoading(true)
    setError('')
    try {
      setStatement(await buildPath(value))
    } catch (requestError) {
      setStatement(null)
      setError(requestError.message)
    } finally {
      setLoading(false)
    }
  }, [buildPath])

  useEffect(() => { load(period) }, [load, period])

  const entries = summaryEntries(statement)
  const rows = statementRows(statement)

  return (
    <section className="form-section statement-panel" dir="rtl">
      <h2>{title}</h2>
      <label className="statement-period">
        {periodType === 'week' ? 'الأسبوع' : 'اليوم'}
        <input
          type={periodType === 'week' ? 'week' : 'date'}
          value={period}
          onChange={(event) => setPeriod(event.target.value)}
        />
      </label>
      {error && <div className="alert error" role="alert">{error}</div>}
      {loading ? <p className="muted">جارٍ تحميل الكشف…</p> : statement && (
        <>
          {entries.length > 0 ? (
            <div className="statement-summary">
              {entries.map((entry) => (
                <div className="order-detail" key={entry.key}>
                  <span>{entry.label}</span>
                  <strong>{entry.text}</strong>
                </div>
              ))}
            </div>
          ) : <p className="muted">لا توجد إجماليات في هذا الكشف.</p>}
          {rows.length > 0 && (
            <ul className="statement-rows">
              {rows.map((row, index) => (
                <li key={row._id || row.id || index}>
                  <span>
                    {row.orderNumber || row.date
                      ? orderDisplayNumber(row) === '—' ? row.date : orderDisplayNumber(row)
                      : `بند ${index + 1}`}
                    {row.status ? ` · ${statusLabel(row.status)}` : ''}
                  </span>
                  <strong>
                    {Number.isFinite(Number(row.netCents ?? row.amountCents ?? row.totalCents))
                      ? formatCents(row.netCents ?? row.amountCents ?? row.totalCents)
                      : ''}
                  </strong>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
