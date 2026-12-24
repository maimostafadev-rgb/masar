import { useCallback, useEffect, useRef, useState } from 'react'
import { NavLink, Route, Routes, useLocation, useParams } from 'react-router-dom'
import './App.css'
import './auth.css'
import AdminDeliverySettings from './components/AdminDeliverySettings'
import LocationPicker from './components/LocationPicker'
import { googleMapsNavigationUrl, isValidCoordinates } from './utils/location'

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000'
const TOKEN_KEY = 'masar_access_token'

async function apiRequest(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...options.headers }
  const token = window.sessionStorage.getItem(TOKEN_KEY)
  if (token) headers.Authorization = `Bearer ${token}`
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers,
  })
  const result = await response.json().catch(() => ({}))
  if (!response.ok || !result.ok) {
    const error = new Error(result.error || 'Something went wrong')
    error.status = response.status
    error.data = result.data
    throw error
  }
  return result.data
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

  return <main><section className="dashboard auth-panel">
    <span className="eyebrow">MASAR ACCOUNT</span>
    <h1>Sign in</h1>
    <p className="about-copy">Merchant, courier, and administrator accounts only.</p>
    {notice && <div className="alert error" role="status">{notice}</div>}
    {error && <div className="alert error">{error}</div>}
    <form className="order-form" onSubmit={submit}>
      <div className="form-section">
        <div className="form-grid">
          <label>Email<input type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
          <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
        </div>
      </div>
      <button className="place-order-button" type="submit" disabled={submitting}>{submitting ? 'Signing in…' : 'Sign in'}</button>
    </form>
  </section></main>
}

function TrackingPage() {
  const { token } = useParams()
  const [order, setOrder] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    apiRequest(`/api/track/${encodeURIComponent(token)}`)
      .then(setOrder)
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [token])

  return <main><section className="dashboard tracking-panel">
    <span className="eyebrow">ORDER TRACKING</span>
    <h1>Your delivery</h1>
    {loading ? <div className="empty-state">Loading tracking information…</div>
      : error ? <div className="alert error">{error}</div>
        : <div className="order-card tracking-card">
          <div className="card-top"><span className="order-number">DELIVERY STATUS</span><StatusBadge status={order.status} /></div>
          <p className="muted">Last updated: {order.updatedAt ? new Date(order.updatedAt).toLocaleString() : 'Not available'}</p>
          {order.deliveredAt && <p className="muted">Delivered: {new Date(order.deliveredAt).toLocaleString()}</p>}
        </div>}
  </section></main>
}

function StatusBadge({ status }) {
  const labels = {
    pending: 'Pending', preparing: 'Preparing', ready: 'Ready',
    searching_courier: 'Finding a courier', assigned: 'Assigned',
    accepted: 'Accepted', rejected: 'Rejected', picked_up: 'Picked up',
    on_the_way: 'On the way', delivered: 'Delivered', cancelled: 'Cancelled',
  }
  return <span className={`status status-${status}`}>{labels[status] || status}</span>
}

function Home({ user }) {
  const destination = user.role === 'courier'
    ? '/courier'
    : user.role === 'merchant' ? '/merchant' : '/orders'
  return <section className="hero">
    <span className="eyebrow">DELIVERY MANAGEMENT PLATFORM</span>
    <h1>Every order, <span>on the right route.</span></h1>
    <p>Masar connects merchants, couriers, customers, and operations in one delivery workflow.</p>
    <NavLink className="primary-link" to={destination}>Open dashboard <span>→</span></NavLink>
    <div className="workflow">
      {['Order created', 'Courier assigned', 'Accepted / Rejected', 'Picked up', 'Delivered'].map((step, index) => <div className="workflow-step" key={step}><b>0{index + 1}</b><span>{step}</span></div>)}
    </div>
  </section>
}

function CourierDashboard() {
  const [orders, setOrders] = useState([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const loadOrders = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    setError('')
    try {
      const nextOrders = await apiRequest('/api/orders/available')
      setOrders((currentOrders) =>
        JSON.stringify(currentOrders) === JSON.stringify(nextOrders)
          ? currentOrders
          : nextOrders
      )
    }
    catch (err) { setError(err.message) }
    finally { if (!silent) setLoading(false) }
  }, [])

  useEffect(() => { loadOrders() }, [loadOrders])

  useEffect(() => {
    // Refresh automatically so newly assigned orders appear without a manual reload.
    const intervalId = window.setInterval(() => loadOrders(true), 5000)
    return () => window.clearInterval(intervalId)
  }, [loadOrders])

  async function respond(orderId, action) {
    setBusyId(orderId); setError(''); setNotice('')
    try {
      const updatedOrder = await apiRequest(`/api/orders/${encodeURIComponent(orderId)}/${action}`, {
        method: 'PATCH',
      })
      setNotice(action === 'accept'
        ? 'Order accepted successfully.'
        : updatedOrder.status === 'assigned'
          ? 'Order rejected and reassigned to another courier.'
          : 'Order rejected; it is waiting for another available courier.')
      await loadOrders()
    } catch (err) { setError(err.message) }
    finally { setBusyId('') }
  }

  return <section className="dashboard">
    <div className="section-heading"><div><span className="eyebrow">COURIER SPACE</span><h1>Available orders</h1><p>Review the orders assigned to you and choose whether to accept or reject each one.</p></div><button className="refresh-button" onClick={() => loadOrders(false)}>↻ Refresh</button></div>
    {error && <div className="alert error">{error}</div>}
    {notice && <div className="alert success">{notice}</div>}
    {loading ? <div className="empty-state">Loading orders…</div> : orders.length === 0 ? <div className="empty-state"><div className="empty-icon">✓</div><h2>You're all caught up</h2><p>There are no orders currently assigned to this courier.</p></div> : <div className="orders-grid">
      {orders.map((order) => <article className="order-card" key={order._id}>
        <div className="card-top"><span className="order-number">ORDER #{String(order._id).slice(-6).toUpperCase()}</span><StatusBadge status={order.status} /></div>
        <h2>{order.customerDetails?.name || 'Customer'}</h2>
        <p className="muted">{order.customerDetails?.phone || 'No phone provided'}</p>
        <div className="order-detail"><span>Delivery address</span><strong>{[
          order.deliveryAddress?.street,
          order.deliveryAddress?.buildingDetails,
          order.deliveryAddress?.landmark,
          order.deliveryAddress?.area || order.deliveryAddress?.city,
          order.deliveryAddress?.governorate,
        ].filter(Boolean).join(', ') || 'Not provided'}</strong></div>
        {googleMapsNavigationUrl(order.deliveryAddress?.location?.coordinates)
          && <a
            className="courier-navigation-link"
            href={googleMapsNavigationUrl(order.deliveryAddress.location.coordinates)}
            target="_blank"
            rel="noreferrer"
          >
            Navigate in Google Maps
          </a>}
        <div className="order-detail"><span>Items</span><strong>{order.items?.length || 0} item(s)</strong></div>
        <div className="order-total">{Number(order.total || 0).toFixed(2)} <small>EGP</small></div>
        <div className="actions"><button disabled={busyId === order._id} onClick={() => respond(order._id, 'accept')}>Accept order</button><button className="reject" disabled={busyId === order._id} onClick={() => respond(order._id, 'reject')}>Reject</button></div>
      </article>)}
    </div>}
  </section>
}

function MerchantDashboard({ user }) {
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
  const [createdOrder, setCreatedOrder] = useState(null)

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
  }

  // Any address change makes the signed price quote stale.
  function invalidateQuote() {
    setQuote(null)
    setCreatedOrder(null)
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
    setCreatedOrder(null)
    setQuote(null)
    if (!formRef.current?.reportValidity()) return
    if (!currentItems().length) {
      setError('اختر منتجاً واحداً على الأقل')
      return
    }
    if (!isValidCoordinates(coordinates)) {
      setError('حدد موقع العميل الحقيقي على الخريطة قبل حساب رسوم التوصيل.')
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
      setError(err.message)
    } finally {
      setQuoting(false)
    }
  }

  async function placeOrder(event) {
    event.preventDefault()
    setError('')
    setCreatedOrder(null)
    if (!quote) {
      setError('احسب رسوم التوصيل وراجعها قبل تأكيد الطلب.')
      return
    }

    setSubmitting(true)
    try {
      const order = await apiRequest('/api/orders', {
        method: 'POST',
        body: JSON.stringify({
          customerDetails: { name: customerName, phone: customerPhone },
          deliveryAddress: currentDeliveryAddress(),
          items: currentItems(),
          quoteToken: quote.quoteToken,
        }),
      })
      setCreatedOrder(order)
      setQuantities({})
      setQuote(null)
    } catch (err) {
      if (err.status === 409 && err.data?.quote) {
        setQuote(err.data.quote)
      }
      setError(err.message)
    } finally {
      setSubmitting(false)
    }
  }

  return <section className="dashboard">
    <div className="section-heading">
      <div><span className="eyebrow">MERCHANT SPACE</span><h1>اطلب أوردر جديد</h1><p>اختر المطعم والمنتجات، ثم أدخل بيانات التوصيل.</p></div>
    </div>
    {error && <div className="alert error">{error}</div>}
    {createdOrder && <div className="alert success">
      {createdOrder.status === 'assigned'
        ? `تم إنشاء الأوردر وتكليف أقرب مندوب بنجاح — رقم: ${String(createdOrder._id).slice(-6).toUpperCase()}`
        : `تم إنشاء الأوردر، ولا يوجد مندوب متاح حالياً — رقم: ${String(createdOrder._id).slice(-6).toUpperCase()}`}
      <div><a href={createdOrder.trackingUrl} target="_blank" rel="noreferrer">رابط تتبع العميل</a></div>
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
            <label>اسم العميل<input required value={customerName} onChange={(event) => setCustomerName(event.target.value)} /></label>
            <label>رقم الهاتف<input required value={customerPhone} onChange={(event) => setCustomerPhone(event.target.value)} /></label>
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
            label="موقع العميل الفعلي على الخريطة"
            value={coordinates}
            onChange={(nextCoordinates) => { setCoordinates(nextCoordinates); invalidateQuote() }}
          />
          <p className="location-hint">اختيار القاهرة والعنوان لا يثبت أن الإحداثيات تقع داخل حدود المحافظة؛ لا يتم فحص الحدود جغرافيًا.</p>
        </div>
        <button className="refresh-button quote-button" type="button" disabled={quoting || submitting || areasLoading} onClick={requestQuote}>
          {quoting ? 'جارٍ حساب المسافة ورسوم التوصيل…' : 'احسب رسوم التوصيل'}
        </button>
        {quote && <div className="order-quote" role="status">
          <strong>رسوم التوصيل: {quote.deliveryFee.toFixed(2)} EGP</strong>
          <span>مسافة الطريق: {(quote.distanceMeters / 1000).toFixed(3)} km</span>
          <span>تم الحساب من موقع المتجر إلى موقع العميل المحددين.</span>
        </div>}
        <button className="place-order-button" type="submit" disabled={submitting || quoting || !quote}>
          {submitting ? 'جارٍ تأكيد السعر وإنشاء الأوردر…' : quote ? `تأكيد الطلب — ${quote.deliveryFee.toFixed(2)} EGP` : 'أكد الطلب بعد مراجعة الرسوم'}
        </button>
      </form>
  </section>
}

function About() {
  return <section className="dashboard"><span className="eyebrow">ABOUT MASAR</span><h1>One connected delivery journey.</h1><p className="about-copy">Masar brings together merchants, couriers, customers, and the operations team. This phase includes courier assignment responses: accept or reject.</p></section>
}

function OrdersHistory() {
  const [orders, setOrders] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const loadOrders = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    setError('')
    try {
      const nextOrders = await apiRequest('/api/orders')
      setOrders((currentOrders) =>
        JSON.stringify(currentOrders) === JSON.stringify(nextOrders)
          ? currentOrders
          : nextOrders
      )
    } catch (err) {
      setError(err.message)
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => { loadOrders() }, [loadOrders])

  useEffect(() => {
    const intervalId = window.setInterval(() => loadOrders(true), 5000)
    return () => window.clearInterval(intervalId)
  }, [loadOrders])

  return <section className="dashboard">
    <div className="section-heading">
      <div><span className="eyebrow">ORDERS HISTORY</span><h1>جميع الأوردرات</h1><p>الأوردر القديم يبقى ظاهراً؛ إنشاء أوردر جديد يضيفه ولا يحذف الأوردرات السابقة.</p></div>
      <button className="refresh-button" onClick={() => loadOrders(false)}>↻ Refresh</button>
    </div>
    {error && <div className="alert error">{error}</div>}
    {loading ? <div className="empty-state">Loading orders…</div> : orders.length === 0
      ? <div className="empty-state"><h2>لا توجد أوردرات</h2></div>
      : <div className="orders-grid">
        {orders.map((order) => <article className="order-card" key={order._id}>
          <div className="card-top"><span className="order-number">ORDER #{String(order._id).slice(-6).toUpperCase()}</span><StatusBadge status={order.status} /></div>
          <h2>{order.customerDetails?.name || 'Customer'}</h2>
          <p className="muted">{order.customerDetails?.phone || 'No phone provided'}</p>
          <div className="order-detail"><span>المندوب</span><strong>{order.assignedCourierId || 'غير مكلف بعد'}</strong></div>
          <div className="order-detail"><span>المحصول</span><strong>{Number(order.total || 0).toFixed(2)} EGP</strong></div>
        </article>)}
      </div>}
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
    return <div className="app-shell"><main><div className="empty-state">Loading account…</div></main></div>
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
      setAuthNotice(`Signed out locally, but server session revocation failed: ${error.message}`)
    } finally {
      window.sessionStorage.removeItem(TOKEN_KEY)
      setUser(null)
    }
  }

  return <div className="app-shell">
    <header className="site-header">
      <NavLink className="brand" to="/">masar<span>.</span></NavLink>
      <nav>
        <NavLink to="/">Home</NavLink>
        {user.role === 'merchant' && <NavLink to="/merchant">اطلب أوردر</NavLink>}
        {user.role === 'courier' && <NavLink to="/courier">Courier dashboard</NavLink>}
        {user.role === 'admin' && <NavLink to="/admin/delivery-settings">Delivery settings</NavLink>}
        <NavLink to="/orders">جميع الأوردرات</NavLink>
      </nav>
      <button className="logout-button" onClick={logout}>Sign out</button>
    </header>
    <main><Routes>
      <Route path="/" element={<Home user={user} />} />
      <Route path="/merchant" element={user.role === 'merchant' ? <MerchantDashboard user={user} /> : <div className="dashboard"><h1>Not authorized</h1></div>} />
      <Route path="/courier" element={user.role === 'courier' ? <CourierDashboard /> : <div className="dashboard"><h1>Not authorized</h1></div>} />
      <Route path="/admin/delivery-settings" element={user.role === 'admin' ? <AdminDeliverySettings apiRequest={apiRequest} /> : <div className="dashboard"><h1>Not authorized</h1></div>} />
      <Route path="/orders" element={<OrdersHistory />} />
      <Route path="/about" element={<About />} />
      <Route path="*" element={<div className="dashboard"><h1>404 — Page not found</h1><NavLink to="/">Back home</NavLink></div>} />
    </Routes></main>
    <footer><span className="brand">masar<span>.</span></span><span>Moving every order forward.</span></footer>
  </div>
}

export default App
