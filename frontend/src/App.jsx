// هيكل التطبيق والتنقل بين الشاشات حسب الدور (تاجر/مندوب/أدمن) وصفحة
// تتبع العميل العامة. الشاشات الكبيرة منفصلة في components، وهنا بس
// تسجيل الدخول وإنشاء طلب التاجر وسجل الطلبات وربط المسارات.
import { useCallback, useEffect, useRef, useState } from 'react'
import { NavLink, Route, Routes, useLocation, useParams } from 'react-router-dom'
import './App.css'
import './auth.css'
import AdminDeliverySettings from './components/AdminDeliverySettings'
import AdminOperations from './components/AdminOperations'
import CourierDashboard from './components/CourierDashboard'
import DeliveryCodeRegenerate from './components/DeliveryCodeRegenerate'
import LocationPicker from './components/LocationPicker'
import StatementPanel from './components/StatementPanel'
import TrackingMap from './components/TrackingMap'
import { isValidCoordinates } from './utils/location'
import {
  addressLabel,
  formatMoneyFields,
  createIdempotencyKey,
  normalizeListResponse,
  orderDisplayNumber,
  orderTotalLabel,
  paginationLabel,
  personName,
  relativeTimeLabel,
  merchantOrderErrorMessage,
  statusLabel,
} from './utils/orders'

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000'
const TOKEN_KEY = 'masar_access_token'

// كل طلبات الشبكة تعدي من هنا: بنضيف التوكن ونحوّل خطأ الباك إند لرسالة
// واحدة. apiRequest بترجع data بس، وapiList بترجع الرد كامل عشان
// القوائم اللي معاها pagination.
async function apiRequestFull(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...options.headers }
  const token = window.sessionStorage.getItem(TOKEN_KEY)
  if (token) headers.Authorization = `Bearer ${token}`
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers,
  })
  const result = await response.json().catch(() => ({}))
  if (!response.ok || result.ok === false) {
    const error = new Error(result.error || 'حدث خطأ غير متوقع')
    error.status = response.status
    error.code = result.code
    error.data = result.data
    throw error
  }
  return result
}

async function apiRequest(path, options = {}) {
  const result = await apiRequestFull(path, options)
  return result.data ?? result
}

function apiList(path, options = {}) {
  return apiRequestFull(path, options)
}

function Login({ onLogin, notice }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  async function submit(event) {
    event.preventDefault()
    setSubmitting(true)
    setError('')
    try {
      const result = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      })
      window.sessionStorage.setItem(TOKEN_KEY, result.token)
      onLogin(result.user)
    } catch (err) {
      setError(err.message)
    } finally {
      setSubmitting(false)
    }
  }

  return <main><section className="dashboard auth-panel" dir="rtl">
    <span className="eyebrow">حساب مسار</span>
    <h1>تسجيل الدخول</h1>
    <p className="about-copy">حسابات التجار والمندوبين والأدمن فقط.</p>
    {notice && <div className="alert error" role="status">{notice}</div>}
    {error && <div className="alert error">{error}</div>}
    <form className="order-form" onSubmit={submit}>
      <div className="form-section">
        <div className="form-grid">
          <label>البريد الإلكتروني<input dir="ltr" type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
          <label>كلمة المرور<input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
        </div>
      </div>
      <button className="place-order-button" type="submit" disabled={submitting}>{submitting ? 'جارٍ تسجيل الدخول…' : 'تسجيل الدخول'}</button>
    </form>
  </section></main>
}

// صفحة تتبع العميل العامة برابط سري: بتتحدث كل 20 ثانية من غير إعادة
// تحميل، والخريطة بتعرض بس المواقع اللي الباك إند سمح بيها في الرد
// (موقع المندوب أثناء الاستلام/الطريق فقط).
const TRACKING_REFRESH_MS = 20000

function TrackingPage() {
  const { token } = useParams()
  const [order, setOrder] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [lastFetchedAt, setLastFetchedAt] = useState(null)

  useEffect(() => {
    let active = true
    async function load(silent) {
      try {
        const result = await apiRequest(`/api/track/${encodeURIComponent(token)}`)
        if (!active) return
        setOrder(result)
        setError('')
        setLastFetchedAt(Date.now())
      } catch (err) {
        if (active && !silent) setError(err.message)
      } finally {
        if (active && !silent) setLoading(false)
      }
    }
    load(false)
    const intervalId = window.setInterval(() => load(true), TRACKING_REFRESH_MS)
    return () => {
      active = false
      window.clearInterval(intervalId)
    }
  }, [token])

  const timestamps = order ? [
    ['تم إنشاء الطلب', order.createdAt],
    ['استلم المندوب الطلب', order.pickedUpAt],
    ['المندوب في الطريق', order.onTheWayAt],
    ['تم التوصيل', order.deliveredAt],
    ['ألغي الطلب', order.cancelledAt],
  ].filter(([, value]) => value) : []

  return <main><section className="dashboard tracking-panel" dir="rtl">
    <span className="eyebrow">تتبع الطلب</span>
    <h1>طلبك في الطريق إليك</h1>
    {loading ? <div className="empty-state">جارٍ تحميل بيانات التتبع…</div>
      : error ? <div className="alert error" role="alert">{error}</div>
        : order && <>
          <div className="order-card tracking-card">
            <div className="card-top">
              <span className="order-number">طلب {orderDisplayNumber(order)}</span>
              <StatusBadge status={order.status} />
            </div>
            {timestamps.map(([label, value]) => (
              <div className="order-detail" key={label}>
                <span>{label}</span>
                <strong>{new Date(value).toLocaleString('ar-EG')}</strong>
              </div>
            ))}
            {lastFetchedAt && (
              <p className="muted">آخر تحديث للصفحة: {relativeTimeLabel(lastFetchedAt)}، وبتتحدث تلقائيًا.</p>
            )}
          </div>
          <TrackingMap tracking={order} />
        </>}
  </section></main>
}

function StatusBadge({ status }) {
  return <span className={`status status-${status}`}>{statusLabel(status)}</span>
}

function Home({ user }) {
  const destination = user.role === 'courier'
    ? '/courier'
    : user.role === 'merchant' ? '/merchant'
    : user.role === 'admin' ? '/admin/operations' : '/orders'
  return <section className="hero" dir="rtl">
    <span className="eyebrow">منصة إدارة التوصيل</span>
    <h1>كل طلب، <span>في مساره الصح.</span></h1>
    <p>مسار بيربط التجار والمندوبين والعملاء وفريق العمليات في رحلة توصيل واحدة.</p>
    <NavLink className="primary-link" to={destination}>افتح لوحة التحكم <span>←</span></NavLink>
    <div className="workflow">
      {['إنشاء الطلب', 'تكليف المندوب', 'قبول / رفض', 'الاستلام', 'التسليم'].map((step, index) => <div className="workflow-step" key={step}><b>0{index + 1}</b><span>{step}</span></div>)}
    </div>
  </section>
}

export function MerchantDashboard({ user }) {
  const merchant = user.profile
  const formRef = useRef(null)
  const [quantities, setQuantities] = useState({})
  const [customerName, setCustomerName] = useState('')
  const [customerPhone, setCustomerPhone] = useState('')
  const [street, setStreet] = useState('')
  const [buildingDetails, setBuildingDetails] = useState('')
  const [landmark, setLandmark] = useState('')
  const [governorate, setGovernorate] = useState('cairo')
  const [areaOptions, setAreaOptions] = useState([])
  const [areaChoice, setAreaChoice] = useState('')
  const [otherArea, setOtherArea] = useState('')
  const [coordinates, setCoordinates] = useState(null)
  const [quote, setQuote] = useState(null)
  const [areasLoading, setAreasLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [quoting, setQuoting] = useState(false)
  const [error, setError] = useState('')
  const [orderActionError, setOrderActionError] = useState('')
  const [createdOrder, setCreatedOrder] = useState(null)
  // مفتاح منع تكرار ثابت لمحاولة الإنشاء الحالية: لو الشبكة قطعت وحاولنا
  // تاني بنفس المفتاح، الباك إند يرجع نفس الطلب بدل ما يعمل طلب مكرر.
  // بيتجدد بعد النجاح أو أي تغيير جوهري في الطلب.
  const idempotencyKeyRef = useRef(createIdempotencyKey())

  useEffect(() => {
    let active = true
    apiRequest('/api/delivery-areas')
      .then((result) => { if (active) setAreaOptions(result.areas) })
      .catch((requestError) => { if (active) setError(requestError.message) })
      .finally(() => { if (active) setAreasLoading(false) })
    return () => { active = false }
  }, [])

  function setQuantity(productId, quantity) {
    setQuantities((current) => ({
      ...current,
      [productId]: Math.max(0, Number(quantity) || 0),
    }))
    startNewAttempt()
  }

  // أي تغيير جوهري (منتجات/عميل/عنوان/موقع) يلغي عرض السعر ويبدأ محاولة
  // إنشاء جديدة بمفتاح منع تكرار جديد، عشان منبعتش بيانات مختلفة بنفس المفتاح.
  function startNewAttempt() {
    idempotencyKeyRef.current = createIdempotencyKey()
  }

  function invalidateQuote() {
    setQuote(null)
    setCreatedOrder(null)
    startNewAttempt()
  }

  function currentItems() {
    return (merchant?.products || [])
      .filter((product) => Number(quantities[product.id]) > 0)
      .map((product) => ({
        productId: product.id,
        quantity: Number(quantities[product.id]),
      }))
  }

  function currentDeliveryAddress() {
    return {
      governorate,
      area: areaChoice === '__other__' ? otherArea.trim() : areaChoice,
      street,
      buildingDetails,
      landmark,
      location: { coordinates },
    }
  }

  async function requestQuote() {
    setError('')
    setOrderActionError('')
    setCreatedOrder(null)
    setQuote(null)
    if (!formRef.current?.reportValidity()) return
    if (!currentItems().length) {
      setOrderActionError('اختر منتجاً واحداً على الأقل قبل حساب رسوم التوصيل.')
      return
    }
    if (!isValidCoordinates(coordinates)) {
      setOrderActionError('حدد موقع العميل الحقيقي على الخريطة قبل حساب رسوم التوصيل.')
      return
    }

    setQuoting(true)
    try {
      const result = await apiRequest('/api/orders/quote', {
        method: 'POST',
        body: JSON.stringify({ deliveryAddress: currentDeliveryAddress() }),
      })
      setQuote(result)
    } catch (err) {
      // خطأ الحساب يظهر جنب الزر اللي اتضغط، مش فوق الصفحة بعيد عنه.
      setOrderActionError(merchantOrderErrorMessage(err))
    } finally {
      setQuoting(false)
    }
  }

  async function placeOrder(event) {
    event.preventDefault()
    setError('')
    setOrderActionError('')
    setCreatedOrder(null)
    if (!quote) {
      setOrderActionError('احسب رسوم التوصيل وراجعها قبل تأكيد الطلب.')
      return
    }

    setSubmitting(true)
    try {
      const order = await apiRequest('/api/orders', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKeyRef.current },
        body: JSON.stringify({
          customerDetails: { name: customerName, phone: customerPhone },
          deliveryAddress: currentDeliveryAddress(),
          items: currentItems(),
          quoteToken: quote.quoteToken,
        }),
      })
      // الرد ممكن يكون الطلب نفسه أو { order, trackingUrl, deliveryCode }.
      const created = order.order
        ? { ...order.order, trackingUrl: order.trackingUrl, deliveryCode: order.deliveryCode }
        : order
      setCreatedOrder(created)
      setQuantities({})
      setQuote(null)
      startNewAttempt()
    } catch (err) {
      if (err.status === 409 && err.data?.quote) {
        setQuote(err.data.quote)
      }
      setOrderActionError(merchantOrderErrorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  const merchantStatementPath = useCallback((week) => apiRequest(
    `/api/merchants/${encodeURIComponent(merchant?._id || merchant?.id || 'me')}/statement?week=${encodeURIComponent(week)}`,
  ), [merchant?._id, merchant?.id])

  return <section className="dashboard">
    <div className="section-heading">
      <div><span className="eyebrow">مساحة التاجر</span><h1>اطلب أوردر جديد</h1><p>اختر المطعم والمنتجات، ثم أدخل بيانات التوصيل.</p></div>
    </div>
    {error && <div className="alert error">{error}</div>}
    {createdOrder && <div className="alert success" dir="rtl" role="status">
      <strong>
        {createdOrder.status === 'assigned'
          ? `تم إنشاء الطلب ${orderDisplayNumber(createdOrder)} وتكليف أقرب مندوب.`
          : `تم إنشاء الطلب ${orderDisplayNumber(createdOrder)}، ولسه بندور على مندوب متاح.`}
      </strong>
      {/* كود التسليم بيظهر مرة واحدة عند الإنشاء؛ لازم يوصل للعميل لأنه
          هيقوله للمندوب مع الصورة لإثبات الاستلام. */}
      {createdOrder.deliveryCode && (
        <div className="delivery-code-box">
          <span>كود تسليم العميل — ابعته للعميل واحتفظ بيه:</span>
          <strong dir="ltr">{createdOrder.deliveryCode}</strong>
        </div>
      )}
      {createdOrder.trackingUrl && (
        <div><a href={createdOrder.trackingUrl} target="_blank" rel="noreferrer">رابط تتبع العميل</a></div>
      )}
    </div>}
      <form ref={formRef} className="order-form" onSubmit={placeOrder}>
        <div className="form-section">
          <h2>المطعم والمنتجات</h2>
          <p className="muted">{merchant?.name} · {merchant?.area}</p>
          <div className="product-grid">
            {(merchant?.products || []).map((product) => <div className="product-card" key={product.id}>
              <div><strong>{product.name}</strong><span>{product.price} EGP</span></div>
              <input aria-label={`الكمية من ${product.name}`} type="number" min="0" step="1" value={quantities[product.id] || 0} onChange={(event) => setQuantity(product.id, event.target.value)} />
            </div>)}
          </div>
        </div>
        <div className="form-section">
          <h2>بيانات العميل والتوصيل</h2>
          <div className="form-grid">
            <label>اسم العميل<input required value={customerName} onChange={(event) => { setCustomerName(event.target.value); startNewAttempt() }} /></label>
            <label>رقم الهاتف<input required value={customerPhone} onChange={(event) => { setCustomerPhone(event.target.value); startNewAttempt() }} /></label>
            <label>المحافظة
              <select required value={governorate} onChange={(event) => { setGovernorate(event.target.value); invalidateQuote() }}>
                <option value="cairo">القاهرة — Cairo Governorate</option>
              </select>
            </label>
            <label>المنطقة / الحي
              <select required value={areaChoice} onChange={(event) => { setAreaChoice(event.target.value); setOtherArea(''); invalidateQuote() }}>
                <option value="">اختر المنطقة</option>
                {areaOptions.map((area) => <option key={area} value={area}>{area}</option>)}
                <option value="__other__">منطقة أخرى بالقاهرة</option>
              </select>
            </label>
            {areaChoice === '__other__' && <label>اسم المنطقة
              <input required value={otherArea} onChange={(event) => { setOtherArea(event.target.value); invalidateQuote() }} />
            </label>}
            <label>الشارع<input required value={street} onChange={(event) => { setStreet(event.target.value); invalidateQuote() }} /></label>
            <label>رقم المبنى / تفاصيل إضافية<input value={buildingDetails} onChange={(event) => { setBuildingDetails(event.target.value); invalidateQuote() }} /></label>
            <label>علامة مميزة قريبة<input value={landmark} onChange={(event) => { setLandmark(event.target.value); invalidateQuote() }} /></label>
          </div>
          <LocationPicker
            apiRequest={apiRequest}
            label="موقع العميل الفعلي على الخريطة"
            value={coordinates}
            onChange={(nextCoordinates) => { setCoordinates(nextCoordinates); invalidateQuote() }}
          />
          <p className="location-hint">اختيار القاهرة والعنوان لا يثبت أن الإحداثيات تقع داخل حدود المحافظة؛ لا يتم فحص الحدود جغرافيًا.</p>
        </div>
        <button className="refresh-button quote-button" type="button" disabled={quoting || submitting || areasLoading} onClick={requestQuote}>
          {quoting ? 'جارٍ حساب المسافة ورسوم التوصيل…' : 'احسب رسوم التوصيل'}
        </button>
        {orderActionError && (
          <div className="alert error order-action-error" role="alert">
            {orderActionError}
          </div>
        )}
        {quote && <div className="order-quote" role="status">
          <strong>رسوم التوصيل: {formatMoneyFields(quote, 'deliveryFeeCents', 'deliveryFee')}</strong>
          {Number.isFinite(Number(quote.distanceMeters)) && (
            <span>
              {quote.pricingMode === 'demo' ? 'مسافة تقريبية للتجربة المحلية' : 'مسافة الطريق'}:
              {' '}{(quote.distanceMeters / 1000).toFixed(2)} كم
            </span>
          )}
          <span>
            {quote.pricingMode === 'demo'
              ? 'ده حساب تجريبي محلي، مش رسوم طريق حقيقية للإنتاج.'
              : 'تم الحساب من موقع المتجر إلى موقع العميل المحددين.'}
          </span>
        </div>}
        {!quote && !orderActionError && (
          <p className="confirm-disabled-reason">
            زر تأكيد الطلب هيتفعّل بعد ما تحسب رسوم التوصيل وتراجعها.
          </p>
        )}
        <button
          className="place-order-button"
          type="submit"
          disabled={submitting || quoting || !quote}
          title={!quote ? 'احسب رسوم التوصيل أولًا عشان زر التأكيد يتفعّل' : undefined}
        >
          {submitting ? 'جارٍ تأكيد السعر وإنشاء الأوردر…' : quote ? `تأكيد الطلب — ${formatMoneyFields(quote, 'deliveryFeeCents', 'deliveryFee')}` : 'أكد الطلب بعد مراجعة الرسوم'}
        </button>
      </form>
      <StatementPanel
        title="كشف حساب الأسبوع"
        periodType="week"
        buildPath={merchantStatementPath}
      />
  </section>
}

function About() {
  return <section className="dashboard" dir="rtl"><span className="eyebrow">عن مسار</span><h1>رحلة توصيل واحدة متصلة.</h1><p className="about-copy">مسار بيجمع التجار والمندوبين والعملاء وفريق العمليات، من إنشاء الطلب لحد إثبات التسليم بالكود والصورة.</p></section>
}

// سجل الطلبات المشترك بين الأدوار: بيقرأ قائمة الطلبات مع ترقيم الصفحات
// وبيتحدث دوريًا. كود التسليم نفسه مش بيظهر هنا؛ التاجر/الأدمن يقدر بس
// يولّد كود جديد لو الأصلي ضاع، والجديد بيظهر مرة واحدة وقت التوليد.
function OrdersHistory({ user }) {
  const [orders, setOrders] = useState([])
  const [pagination, setPagination] = useState(null)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const loadOrders = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const envelope = await apiList(`/api/orders?page=${page}&limit=50`)
      const { items, pagination: nextPagination } = normalizeListResponse(envelope)
      setOrders((currentOrders) =>
        JSON.stringify(currentOrders) === JSON.stringify(items)
          ? currentOrders
          : items
      )
      setPagination(nextPagination)
      setError('')
    } catch (err) {
      if (!silent) setError(err.message)
    } finally {
      if (!silent) setLoading(false)
    }
  }, [page])

  useEffect(() => { loadOrders() }, [loadOrders])

  useEffect(() => {
    const intervalId = window.setInterval(() => loadOrders(true), 15000)
    return () => window.clearInterval(intervalId)
  }, [loadOrders])

  const totalPages = pagination?.totalPages ?? pagination?.pages

  return <section className="dashboard" dir="rtl">
    <div className="section-heading">
      <div><span className="eyebrow">سجل الطلبات</span><h1>جميع الطلبات</h1><p>الطلبات القديمة تفضل ظاهرة؛ إنشاء طلب جديد بيضيفه ولا يحذف اللي قبله.</p></div>
      <button className="refresh-button" type="button" onClick={() => loadOrders(false)}>تحديث</button>
    </div>
    {error && <div className="alert error" role="alert">{error}</div>}
    {loading ? <div className="empty-state">جارٍ تحميل الطلبات…</div> : orders.length === 0
      ? <div className="empty-state"><h2>لا توجد طلبات</h2></div>
      : <div className="orders-grid">
        {orders.map((order) => <article className="order-card" key={order._id || order.id}>
          <div className="card-top"><span className="order-number">طلب {orderDisplayNumber(order)}</span><StatusBadge status={order.status} /></div>
          <h2>{personName(order.customer || order.customerDetails, 'العميل')}</h2>
          <p className="muted">{order.customer?.phone || order.customerDetails?.phone || ''}</p>
          <div className="order-detail"><span>المتجر</span><strong>{personName(order.merchant, '—')}</strong></div>
          <div className="order-detail"><span>عنوان التسليم</span><strong>{addressLabel(order.deliveryAddress)}</strong></div>
          <div className="order-detail"><span>المندوب</span><strong>{personName(order.courier, '') || order.assignedCourierId || 'غير مكلف بعد'}</strong></div>
          <div className="order-detail"><span>الإجمالي</span><strong>{orderTotalLabel(order)}</strong></div>
          {['merchant', 'admin'].includes(user?.role) && (
            <DeliveryCodeRegenerate order={order} apiRequest={apiRequest} />
          )}
        </article>)}
      </div>}
    {pagination && (
      <div className="pagination-bar">
        <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>السابق</button>
        <span>{paginationLabel(pagination)}</span>
        <button type="button" disabled={totalPages != null && page >= totalPages} onClick={() => setPage(page + 1)}>التالي</button>
      </div>
    )}
  </section>
}

function App() {
  const location = useLocation()
  const [user, setUser] = useState(null)
  const [authLoading, setAuthLoading] = useState(true)
  const [authNotice, setAuthNotice] = useState('')

  useEffect(() => {
    if (!window.sessionStorage.getItem(TOKEN_KEY)) {
      setAuthLoading(false)
      return
    }

    let active = true
    apiRequest('/api/auth/me')
      .then((account) => { if (active) setUser(account) })
      .catch(() => {
        window.sessionStorage.removeItem(TOKEN_KEY)
        if (active) setUser(null)
      })
      .finally(() => { if (active) setAuthLoading(false) })

    return () => { active = false }
  }, [])

  if (location.pathname.startsWith('/track/')) {
    return <div className="app-shell"><Routes><Route path="/track/:token" element={<TrackingPage />} /></Routes></div>
  }

  if (authLoading) {
    return <div className="app-shell"><main><div className="empty-state">جارٍ تحميل الحساب…</div></main></div>
  }

  if (!user) {
    return <div className="app-shell">
      <header className="site-header"><NavLink className="brand" to="/">masar<span>.</span></NavLink><span className="header-tag">SMART DELIVERY</span></header>
      <Login onLogin={(account) => { setUser(account); setAuthNotice('') }} notice={authNotice} />
      <footer><span className="brand">masar<span>.</span></span><span>Moving every order forward.</span></footer>
    </div>
  }

  async function logout() {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' })
      setAuthNotice('')
    } catch (error) {
      setAuthNotice(`تم تسجيل الخروج محليًا، لكن إلغاء الجلسة على الخادم فشل: ${error.message}`)
    } finally {
      window.sessionStorage.removeItem(TOKEN_KEY)
      setUser(null)
    }
  }

  return <div className="app-shell">
    <header className="site-header">
      <NavLink className="brand" to="/">masar<span>.</span></NavLink>
      <nav>
        <NavLink to="/">الرئيسية</NavLink>
        {user.role === 'merchant' && <NavLink to="/merchant">طلب جديد</NavLink>}
        {user.role === 'courier' && <NavLink to="/courier">لوحة المندوب</NavLink>}
        {user.role === 'admin' && <NavLink to="/admin/operations">غرفة العمليات</NavLink>}
        {user.role === 'admin' && <NavLink to="/admin/delivery-settings">إعدادات التوصيل</NavLink>}
        <NavLink to="/orders">جميع الطلبات</NavLink>
      </nav>
      <button className="logout-button" type="button" onClick={logout}>تسجيل الخروج</button>
    </header>
    <main><Routes>
      <Route path="/" element={<Home user={user} />} />
      <Route path="/merchant" element={user.role === 'merchant' ? <MerchantDashboard user={user} /> : <div className="dashboard"><h1>غير مصرح</h1></div>} />
      <Route path="/courier" element={user.role === 'courier' ? <CourierDashboard user={user} apiRequest={apiRequest} apiList={apiList} /> : <div className="dashboard"><h1>غير مصرح</h1></div>} />
      <Route path="/admin/operations" element={user.role === 'admin' ? <AdminOperations apiRequest={apiRequest} apiList={apiList} /> : <div className="dashboard"><h1>غير مصرح</h1></div>} />
      <Route path="/admin/delivery-settings" element={user.role === 'admin' ? <AdminDeliverySettings apiRequest={apiRequest} /> : <div className="dashboard"><h1>غير مصرح</h1></div>} />
      <Route path="/orders" element={<OrdersHistory user={user} />} />
      <Route path="/about" element={<About />} />
      <Route path="*" element={<div className="dashboard"><h1>404 — Page not found</h1><NavLink to="/">Back home</NavLink></div>} />
    </Routes></main>
    <footer><span className="brand">masar<span>.</span></span><span>Moving every order forward.</span></footer>
  </div>
}

export default App
