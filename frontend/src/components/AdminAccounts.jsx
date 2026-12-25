// إدارة حسابات التجار والمندوبين من شاشة الأدمن: المندوب والتاجر مرتبطان
// بملف موجود، والأدمن الإضافي لا يحتاج profileId.
import { useEffect, useState } from 'react'

export default function AdminAccounts({ apiRequest }) {
  const [role, setRole] = useState('merchant')
  const [merchants, setMerchants] = useState([])
  const [couriers, setCouriers] = useState([])
  const [profileId, setProfileId] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let active = true
    Promise.all([
      apiRequest('/api/merchants'),
      apiRequest('/api/couriers'),
    ]).then(([merchantList, courierList]) => {
      if (!active) return
      setMerchants(merchantList)
      setCouriers(courierList)
      setProfileId(String((role === 'merchant' ? merchantList : courierList)[0]?._id || ''))
    }).catch((requestError) => {
      if (active) setError(requestError.message)
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [apiRequest])

  function changeRole(event) {
    const nextRole = event.target.value
    setRole(nextRole)
    const profiles = nextRole === 'merchant' ? merchants : nextRole === 'courier' ? couriers : []
    setProfileId(String(profiles[0]?._id || ''))
    setNotice('')
  }

  async function submit(event) {
    event.preventDefault()
    setError('')
    setNotice('')
    if (role !== 'admin' && !profileId) {
      setError(role === 'merchant'
        ? 'اختر تاجرًا لإسناد الحساب له.'
        : 'اختر مندوبًا لإسناد الحساب له.')
      return
    }
    setSubmitting(true)
    try {
      await apiRequest('/api/admin/accounts', {
        method: 'POST',
        body: JSON.stringify({
          role,
          ...(role === 'admin' ? {} : { profileId }),
          email,
          password,
        }),
      })
      setNotice('تم إنشاء الحساب بنجاح.')
      setEmail('')
      setPassword('')
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setSubmitting(false)
    }
  }

  const profiles = role === 'merchant' ? merchants : role === 'courier' ? couriers : []

  return (
    <section className="dashboard" dir="rtl">
      <div className="section-heading">
        <div>
          <span className="eyebrow">إدارة المنصة</span>
          <h1>حسابات التاجر والمندوب</h1>
          <p>أنشئ حساب دخول واربطه بملف تاجر أو مندوب موجود.</p>
        </div>
      </div>
      {error && <div className="alert error" role="alert">{error}</div>}
      {notice && <div className="alert success" role="status">{notice}</div>}
      {loading ? <div className="empty-state">جارٍ تحميل الملفات…</div> : (
        <form className="form-section account-form" onSubmit={submit}>
          <div className="form-grid">
            <label>
              نوع الحساب
              <select value={role} onChange={changeRole}>
                <option value="merchant">تاجر</option>
                <option value="courier">مندوب</option>
                <option value="admin">أدمن إضافي</option>
              </select>
            </label>
            {role !== 'admin' && (
              <label>
                {role === 'merchant' ? 'التاجر' : 'المندوب'}
                <select value={profileId} onChange={(event) => setProfileId(event.target.value)}>
                  {profiles.map((profile) => (
                    <option key={profile._id} value={profile._id}>
                      {profile.name || profile.businessName || profile._id}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              البريد الإلكتروني
              <input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
            </label>
            <label>
              كلمة المرور
              <input type="password" minLength={12} required value={password} onChange={(event) => setPassword(event.target.value)} />
            </label>
          </div>
          {role !== 'admin' && profiles.length === 0 && (
            <p className="alert error">
              لا توجد ملفات {role === 'merchant' ? 'تجار' : 'مندوبين'} متاحة حاليًا.
            </p>
          )}
          <button
            className="place-order-button"
            type="submit"
            disabled={submitting || (role !== 'admin' && profiles.length === 0)}
          >
            {submitting ? 'جارٍ إنشاء الحساب…' : 'إنشاء الحساب'}
          </button>
        </form>
      )}
    </section>
  )
}
