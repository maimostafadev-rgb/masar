// نموذج إثبات التسليم للمندوب: كود التسليم اللي مع العميل + صورة.
// بنتحقق من نوع الصورة وحجمها في المتصفح قبل الإرسال، وبنبعتها base64
// جوه JSON؛ التخزين الفعلي (GridFS) مسؤولية الباك إند.
// قاعدة مهمة: التسليم بيتم بـPOST /deliver بس، وممنوع PATCH لحالة delivered
// من الواجهة عشان الكود والصورة يتوثقوا مع بعض.
import { useEffect, useRef, useState } from 'react'
import {
  dataUrlToBase64,
  orderDisplayNumber,
  orderId,
  validateDeliveryPhoto,
} from '../utils/orders'

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة.'))
    reader.readAsDataURL(file)
  })
}

export default function DeliveryForm({ order, apiRequest, onDelivered }) {
  const [code, setCode] = useState('')
  const [photo, setPhoto] = useState(null)
  const [previewUrl, setPreviewUrl] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const previewRef = useRef('')

  // بنحرر رابط المعاينة المؤقت لما الصورة تتغير أو النموذج يقفل.
  useEffect(() => () => {
    if (previewRef.current) URL.revokeObjectURL(previewRef.current)
  }, [])

  function choosePhoto(event) {
    const file = event.target.files?.[0] || null
    setError('')
    if (previewRef.current) URL.revokeObjectURL(previewRef.current)
    previewRef.current = ''
    setPreviewUrl('')
    setPhoto(null)
    if (!file) return
    const validationError = validateDeliveryPhoto(file)
    if (validationError) {
      setError(validationError)
      event.target.value = ''
      return
    }
    previewRef.current = URL.createObjectURL(file)
    setPreviewUrl(previewRef.current)
    setPhoto(file)
  }

  async function submit(event) {
    event.preventDefault()
    setError('')
    if (!code.trim()) {
      setError('ادخل كود التسليم اللي مع العميل.')
      return
    }
    const validationError = validateDeliveryPhoto(photo)
    if (validationError) {
      setError(validationError)
      return
    }
    setSubmitting(true)
    try {
      const dataUrl = await readFileAsDataUrl(photo)
      const updated = await apiRequest(
        `/api/orders/${encodeURIComponent(orderId(order))}/deliver`,
        {
          method: 'POST',
          body: JSON.stringify({
            code: code.trim(),
            photo: {
              contentType: photo.type,
              dataBase64: dataUrlToBase64(dataUrl),
            },
          }),
        },
      )
      onDelivered?.(updated)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form className="delivery-form" dir="rtl" onSubmit={submit}>
      <h3>إثبات تسليم الطلب {orderDisplayNumber(order)}</h3>
      <p className="muted">
        اطلب كود التسليم من العميل، وصوّر الطلب عند التسليم.
        الصورة JPEG أو PNG أو WebP وبحد أقصى 5 ميجابايت.
      </p>
      {error && <div className="alert error" role="alert">{error}</div>}
      <label>
        كود التسليم
        <input
          inputMode="numeric"
          autoComplete="one-time-code"
          required
          value={code}
          onChange={(event) => setCode(event.target.value)}
          placeholder="الكود اللي وصل للعميل"
        />
      </label>
      <label>
        صورة إثبات التسليم
        <input
          type="file"
          accept="image/jpeg,image/png,image/webp"
          capture="environment"
          onChange={choosePhoto}
        />
      </label>
      {previewUrl && (
        <img className="delivery-preview" src={previewUrl} alt="معاينة صورة إثبات التسليم" />
      )}
      <button className="place-order-button" type="submit" disabled={submitting || !photo}>
        {submitting ? 'جارٍ تأكيد التسليم…' : 'تأكيد التسليم بالكود والصورة'}
      </button>
    </form>
  )
}
