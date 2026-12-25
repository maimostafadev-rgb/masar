// إعدادات التوصيل للأدمن: أسعار التوصيل ومواقع استلام التجار على الخريطة.
// موقع الاستلام لازم يكون الحقيقي لأن رسوم التوصيل بتتحسب منه، فممنوع
// نستخدم إحداثيات تقريبية للمنطقة بدل موقع المحل.
import { useEffect, useState } from 'react'
import LocationPicker from './LocationPicker'
import { isValidCoordinates } from '../utils/location'

export default function AdminDeliverySettings({ apiRequest }) {
  const [merchants, setMerchants] = useState([])
  const [pricing, setPricing] = useState({ baseFee: '', pricePerKm: '' })
  const [selectedMerchantId, setSelectedMerchantId] = useState('')
  const [location, setLocation] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    // بنتجاهل الردود المتأخرة لو الشاشة اتقفلت قبل ما توصل.
    let active = true
    Promise.all([
      apiRequest('/api/merchants'),
      apiRequest('/api/admin/delivery-pricing'),
    ]).then(([merchantList, settings]) => {
      if (!active) return
      setMerchants(merchantList)
      setPricing({
        baseFee: String(settings.baseFee),
        pricePerKm: String(settings.pricePerKm),
      })
      if (merchantList.length) {
        setSelectedMerchantId(String(merchantList[0]._id))
        setLocation(merchantList[0].location?.coordinates || null)
      }
    }).catch((requestError) => {
      if (active) setError(requestError.message)
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [apiRequest])

  function selectMerchant(event) {
    const merchantId = event.target.value
    const merchant = merchants.find((entry) => String(entry._id) === merchantId)
    setSelectedMerchantId(merchantId)
    setLocation(merchant?.location?.coordinates || null)
    setNotice('')
  }

  async function savePricing(event) {
    event.preventDefault()
    setError('')
    setNotice('')
    setSaving(true)
    try {
      const settings = await apiRequest('/api/admin/delivery-pricing', {
        method: 'PATCH',
        body: JSON.stringify({
          baseFee: Number(pricing.baseFee),
          pricePerKm: Number(pricing.pricePerKm),
        }),
      })
      setPricing({
        baseFee: String(settings.baseFee),
        pricePerKm: String(settings.pricePerKm),
      })
      setNotice('تم حفظ أسعار التوصيل.')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setSaving(false)
    }
  }

  async function saveLocation() {
    setError('')
    setNotice('')
    if (!selectedMerchantId || !isValidCoordinates(location)) {
      setError('حدد موقع استلام التاجر على الخريطة قبل الحفظ.')
      return
    }

    setSaving(true)
    try {
      await apiRequest(
        `/api/admin/merchants/${encodeURIComponent(selectedMerchantId)}/location`,
        {
          method: 'PATCH',
          body: JSON.stringify({ coordinates: location }),
        }
      )
      setMerchants((current) => current.map((merchant) => (
        String(merchant._id) === selectedMerchantId
          ? { ...merchant, location: { coordinates: location } }
          : merchant
      )))
      setNotice('تم حفظ موقع استلام التاجر.')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setSaving(false)
    }
  }

  return <section className="dashboard" dir="rtl">
    <div className="section-heading">
      <div>
        <span className="eyebrow">إعدادات الأدمن</span>
        <h1>مواقع وأسعار التوصيل</h1>
        <p>احفظ موقع الاستلام الحقيقي لكل تاجر؛ الإحداثيات التقريبية للمنطقة لا تستخدم في حساب الرسوم.</p>
      </div>
    </div>
    {error && <div className="alert error" role="alert">{error}</div>}
    {notice && <div className="alert success" role="status">{notice}</div>}
    {loading ? <div className="empty-state">جارٍ تحميل إعدادات التوصيل…</div> : <>
      <form className="form-section" onSubmit={savePricing}>
        <h2>أسعار التوصيل</h2>
        <div className="form-grid">
          <label>الرسوم الأساسية (جنيه)<input type="number" min="0" step="0.01" required value={pricing.baseFee} onChange={(event) => setPricing((current) => ({ ...current, baseFee: event.target.value }))} /></label>
          <label>سعر الكيلومتر (جنيه)<input type="number" min="0" step="0.01" required value={pricing.pricePerKm} onChange={(event) => setPricing((current) => ({ ...current, pricePerKm: event.target.value }))} /></label>
        </div>
        <button className="place-order-button" type="submit" disabled={saving}>حفظ الأسعار</button>
      </form>

      <div className="form-section">
        <h2>مواقع استلام التجار</h2>
        {merchants.length === 0
          ? <p className="muted">لا توجد ملفات تجار متاحة.</p>
          : <>
            <label className="select-label" htmlFor="merchant-location-select">التاجر</label>
            <select id="merchant-location-select" value={selectedMerchantId} onChange={selectMerchant}>
              {merchants.map((merchant) => <option key={merchant._id} value={merchant._id}>
                {merchant.name} — {merchant.area}
              </option>)}
            </select>
            <LocationPicker apiRequest={apiRequest} label="موقع استلام المحل الفعلي" value={location} onChange={setLocation} />
            <button className="place-order-button" type="button" disabled={saving || !isValidCoordinates(location)} onClick={saveLocation}>
              حفظ موقع الاستلام
            </button>
          </>}
      </div>
    </>}
  </section>
}
