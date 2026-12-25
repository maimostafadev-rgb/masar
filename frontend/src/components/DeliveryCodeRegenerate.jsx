// زر إعادة توليد كود التسليم للتاجر صاحب الطلب والأدمن، لو الكود الأصلي
// ضاع. الكود القديم بيبطل فورًا، والجديد بيظهر مرة واحدة هنا بس عشان
// يتبعت للعميل — مفيش طريقة نجيبه تاني بعدين لأنه مش محفوظ كنص.
import { useState } from 'react'
import { orderDisplayNumber, orderId } from '../utils/orders'

const TERMINAL_STATUSES = ['delivered', 'cancelled']

function regenerateErrorMessage(error) {
  if (error?.code === 'DELIVERY_CODE_ORDER_CLOSED' || error?.status === 409) {
    return 'الطلب ده اتقفل خلاص، فمش هينفع نولّد له كود تسليم جديد.'
  }
  if (error?.status === 429) {
    return 'طلبات إعادة توليد الكود كتيرة. استنى دقيقة وحاول تاني.'
  }
  if (error?.status === 403 || error?.status === 404) {
    return 'مش مسموح تعيد توليد كود الطلب ده، أو الطلب مش موجود.'
  }
  return 'معرفناش نولّد كود جديد دلوقتي. حاول تاني، ولو المشكلة فضلت ابعت لقطة شاشة.'
}

export default function DeliveryCodeRegenerate({ order, apiRequest }) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [newCode, setNewCode] = useState('')
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')

  if (!order || TERMINAL_STATUSES.includes(order.status)) return null

  async function regenerate() {
    setBusy(true)
    setError('')
    setCopied(false)
    try {
      const result = await apiRequest(
        `/api/orders/${encodeURIComponent(orderId(order))}/delivery-code/regenerate`,
        { method: 'POST', body: JSON.stringify({}) },
      )
      setNewCode(result.deliveryCode || '')
      setConfirming(false)
    } catch (requestError) {
      setError(regenerateErrorMessage(requestError))
    } finally {
      setBusy(false)
    }
  }

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(newCode)
      setCopied(true)
    } catch {
      setError('النسخ التلقائي منفعش. انسخ الكود يدويًا واحفظه قبل ما تقفل الصفحة.')
    }
  }

  return (
    <div className="delivery-code-regenerate">
      {newCode ? (
        <div className="delivery-code-box" role="status">
          <span>
            كود التسليم الجديد لطلب {orderDisplayNumber(order)} — بيظهر مرة واحدة،
            احفظه وابعتُه للعميل:
          </span>
          <strong dir="ltr">{newCode}</strong>
          <button type="button" className="refresh-button" onClick={copyCode}>
            {copied ? 'اتنسخ ✓' : 'نسخ الكود'}
          </button>
          <p className="muted">الكود القديم بطل خلاص ومش هيشتغل مع المندوب.</p>
        </div>
      ) : confirming ? (
        <div className="delivery-code-confirm" role="group" aria-label="تأكيد إعادة توليد كود التسليم">
          <p>
            متأكد؟ أول ما تولّد كود جديد، <strong>الكود القديم هيبطل فورًا</strong>
            {' '}ولازم تبعت الجديد للعميل.
          </p>
          <div className="actions">
            <button type="button" disabled={busy} onClick={regenerate}>
              {busy ? 'جارٍ توليد كود جديد…' : 'أيوه، ولّد كود جديد'}
            </button>
            <button
              type="button"
              className="reject"
              disabled={busy}
              onClick={() => { setConfirming(false); setError('') }}
            >
              تراجع
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="refresh-button delivery-code-regenerate-button"
          onClick={() => { setConfirming(true); setError('') }}
        >
          إعادة توليد كود التسليم
        </button>
      )}
      {error && <div className="alert error" role="alert">{error}</div>}
    </div>
  )
}
