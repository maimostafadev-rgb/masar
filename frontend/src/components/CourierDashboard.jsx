// واجهة المندوب: التوفر لاستقبال الطلبات، العروض بمهلتها، الطلب النشط
// ومراحله (استلام ثم في الطريق ثم تسليم بالكود والصورة)، وكشف اليوم.
// قاعدة الموقع: GPS بيتبعت دوريًا بس لما المندوب متاح أو معاه طلب نشط،
// وبيقف فورًا لما الشرطين يخلصوا — مفيش تتبع والمندوب مش شغال.
import { useCallback, useEffect, useRef, useState } from 'react'
import DeliveryForm from './DeliveryForm'
import StatementPanel from './StatementPanel'
import { googleMapsNavigationUrl } from '../utils/location'
import {
  ACTIVE_COURIER_STATUSES,
  addressLabel,
  formatCountdown,
  normalizeListResponse,
  offerSecondsLeft,
  orderDisplayNumber,
  orderId,
  orderTotalLabel,
  personName,
  statusLabel,
} from '../utils/orders'

const OFFERS_REFRESH_MS = 10000
const LOCATION_SEND_INTERVAL_MS = 20000

// عد تنازلي لمهلة قبول العرض؛ لما يخلص بنعلّم العرض منتهي وبنوقف القبول
// في الواجهة، والباك إند هو الحكم النهائي لو المهلة خلصت عنده قبلها.
function OfferCountdown({ offerExpiresAt }) {
  const [secondsLeft, setSecondsLeft] = useState(() => offerSecondsLeft(offerExpiresAt))
  useEffect(() => {
    setSecondsLeft(offerSecondsLeft(offerExpiresAt))
    if (!offerExpiresAt) return undefined
    const intervalId = window.setInterval(
      () => setSecondsLeft(offerSecondsLeft(offerExpiresAt)),
      1000,
    )
    return () => window.clearInterval(intervalId)
  }, [offerExpiresAt])

  if (secondsLeft == null) return null
  return (
    <p className={secondsLeft === 0 ? 'offer-countdown expired' : 'offer-countdown'} role="status">
      {secondsLeft === 0
        ? 'انتهت مهلة هذا العرض'
        : `مهلة قبول العرض: ${formatCountdown(secondsLeft)}`}
    </p>
  )
}

function isOfferExpired(order) {
  return offerSecondsLeft(order.offerExpiresAt) === 0
}

export default function CourierDashboard({ user, apiRequest, apiList }) {
  const profile = user?.profile || {}
  // الباك إند بيرجع status؛ قراءة available وحدها كانت تعرض حالة غلط.
  const [available, setAvailable] = useState(
    () => profile.status === 'available',
  )
  const [offers, setOffers] = useState([])
  const [activeOrders, setActiveOrders] = useState([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState('')
  const [availabilityBusy, setAvailabilityBusy] = useState(false)
  const [locationState, setLocationState] = useState('off') // off | waiting | sending | error
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const lastLocationSentAt = useRef(0)

  const loadOrders = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const [offersEnvelope, ordersEnvelope] = await Promise.all([
        apiList('/api/orders/available'),
        apiList('/api/orders?limit=50'),
      ])
      setOffers(normalizeListResponse(offersEnvelope).items)
      setActiveOrders(
        normalizeListResponse(ordersEnvelope).items
          .filter((order) => ACTIVE_COURIER_STATUSES.includes(order.status)),
      )
    } catch (requestError) {
      if (!silent) setError(requestError.message)
    } finally {
      if (!silent) setLoading(false)
    }
  }, [apiList])

  useEffect(() => { loadOrders() }, [loadOrders])
  useEffect(() => {
    const intervalId = window.setInterval(() => loadOrders(true), OFFERS_REFRESH_MS)
    return () => window.clearInterval(intervalId)
  }, [loadOrders])

  const hasActiveOrder = activeOrders.length > 0
  const shouldShareLocation = available || hasActiveOrder

  // إرسال الموقع: بنراقب GPS ونبعت بحد أقصى مرة كل 20 ثانية عشان منزحمش
  // الشبكة والبطارية. التنظيف بيوقف المراقبة فورًا لما التوفر/الطلب يخلص.
  useEffect(() => {
    if (!shouldShareLocation) {
      setLocationState('off')
      return undefined
    }
    if (!navigator.geolocation) {
      setLocationState('error')
      return undefined
    }
    setLocationState('waiting')
    const watchId = navigator.geolocation.watchPosition(
      ({ coords }) => {
        const now = Date.now()
        if (now - lastLocationSentAt.current < LOCATION_SEND_INTERVAL_MS) return
        lastLocationSentAt.current = now
        apiRequest('/api/couriers/me/location', {
          method: 'PATCH',
          body: JSON.stringify({ coordinates: [coords.longitude, coords.latitude] }),
        }).then(
          () => setLocationState('sending'),
          () => {
            // فشل الإرسال لا يتحسب نجاحًا، ونسمح بإعادة المحاولة مع GPS التالي.
            lastLocationSentAt.current = 0
            setLocationState('error')
          },
        )
      },
      () => setLocationState('error'),
      { enableHighAccuracy: true, maximumAge: 10000 },
    )
    return () => navigator.geolocation.clearWatch(watchId)
  }, [shouldShareLocation, apiRequest])

  async function toggleAvailability() {
    const nextAvailable = !available
    setAvailabilityBusy(true)
    setError('')
    try {
      const response = await apiRequest('/api/couriers/me/availability', {
        method: 'PATCH',
        body: JSON.stringify({ available: nextAvailable }),
      })
      // نعرض حالة الخادم الفعلية، فقد يبقى المندوب مشغولًا بطلب نشط.
      const actualStatus = response?.data?.status ?? response?.status
      const actualAvailable = actualStatus ? actualStatus === 'available' : nextAvailable
      setAvailable(actualAvailable)
      setNotice(actualStatus === 'busy'
        ? 'أنت مشغول بطلب نشط، وستبقى غير متاح لعروض جديدة حتى تنهيه.'
        : actualAvailable
          ? 'أنت الآن متاح لاستقبال الطلبات، وسيُرسل موقعك بعد نجاح تحديد GPS.'
          : 'أنت الآن غير متاح. إرسال الموقع هيقف لو مفيش طلب نشط معاك.')
      if (nextAvailable) loadOrders(true)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setAvailabilityBusy(false)
    }
  }

  async function respond(order, action) {
    setBusyId(orderId(order))
    setError('')
    setNotice('')
    try {
      await apiRequest(`/api/orders/${encodeURIComponent(orderId(order))}/${action}`, {
        method: 'PATCH',
      })
      setNotice(action === 'accept' ? 'قبلت الطلب. توجه للمتجر للاستلام.' : 'رفضت العرض.')
      await loadOrders(true)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusyId('')
    }
  }

  // مراحل الطلب بعد القبول: استلمت من المتجر ثم في الطريق للعميل.
  // التسليم نفسه مش هنا؛ بيتم من نموذج الكود والصورة بس.
  async function advanceStatus(order, status) {
    setBusyId(orderId(order))
    setError('')
    try {
      await apiRequest(`/api/orders/${encodeURIComponent(orderId(order))}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      })
      setNotice(status === 'picked_up'
        ? 'تم تسجيل الاستلام. موقعك بقى ظاهر للعميل في التتبع.'
        : 'أنت الآن في الطريق للعميل.')
      await loadOrders(true)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusyId('')
    }
  }

  const courierStatementPath = useCallback((date) => apiRequest(
    `/api/couriers/${encodeURIComponent(profile._id || profile.id || 'me')}/statement?date=${encodeURIComponent(date)}`,
  ), [apiRequest, profile._id, profile.id])

  return (
    <section className="dashboard" dir="rtl">
      <div className="section-heading">
        <div>
          <span className="eyebrow">مساحة المندوب</span>
          <h1>طلباتك والعروض</h1>
          <p>فعّل التوفر لاستقبال عروض جديدة، وراجع مهلة كل عرض قبل القبول.</p>
        </div>
        <button className="refresh-button" type="button" onClick={() => loadOrders(false)}>
          تحديث
        </button>
      </div>

      <div className="availability-card">
        <div>
          <strong>{available ? 'أنت متاح الآن' : 'أنت غير متاح'}</strong>
          <p className="muted">
            {locationState === 'sending'
              ? 'تم إرسال موقعك، وسيتحدث دوريًا أثناء التوفر أو وجود طلب نشط.'
              : locationState === 'waiting'
                ? 'جارٍ تحديد موقعك… لم يصل موقع حديث للخادم بعد.'
                : locationState === 'error'
                  ? 'تعذر تحديد موقعك أو إرساله. اسمح بالموقع في المتصفح وابقَ في هذه الصفحة، فلن تصلك عروض جديدة من دون موقع حديث.'
                  : 'إرسال الموقع متوقف.'}
          </p>
        </div>
        <button
          type="button"
          className={available ? 'availability-toggle on' : 'availability-toggle'}
          aria-pressed={available}
          disabled={availabilityBusy}
          onClick={toggleAvailability}
        >
          {availabilityBusy ? 'جارٍ الحفظ…' : available ? 'إيقاف التوفر' : 'أنا متاح'}
        </button>
      </div>

      {error && <div className="alert error" role="alert">{error}</div>}
      {notice && <div className="alert success" role="status">{notice}</div>}

      <h2 className="section-subtitle">طلبات نشطة معاك</h2>
      {loading ? <div className="empty-state">جارٍ تحميل الطلبات…</div>
        : activeOrders.length === 0
          ? <div className="empty-state"><p>مفيش طلب نشط معاك حاليًا.</p></div>
          : <div className="orders-grid">
            {activeOrders.map((order) => {
              const navigationUrl = googleMapsNavigationUrl(
                order.deliveryAddress?.location?.coordinates
                  || order.customerLocation?.coordinates
                  || order.customerLocation,
              )
              return (
                <article className="order-card" key={orderId(order)}>
                  <div className="card-top">
                    <span className="order-number">طلب {orderDisplayNumber(order)}</span>
                    <span className={`status status-${order.status}`}>{statusLabel(order.status)}</span>
                  </div>
                  <h2>{personName(order.customer || order.customerDetails, 'العميل')}</h2>
                  <p className="muted">{order.customer?.phone || order.customerDetails?.phone || ''}</p>
                  <div className="order-detail">
                    <span>المتجر</span>
                    <strong>{personName(order.merchant, 'المتجر')}</strong>
                  </div>
                  <div className="order-detail">
                    <span>عنوان التسليم</span>
                    <strong>{addressLabel(order.deliveryAddress)}</strong>
                  </div>
                  <div className="order-total">{orderTotalLabel(order)}</div>
                  {navigationUrl && (
                    <a className="courier-navigation-link" href={navigationUrl} target="_blank" rel="noreferrer">
                      التنقل في خرائط جوجل
                    </a>
                  )}
                  {order.status === 'accepted' && (
                    <div className="actions">
                      <button
                        type="button"
                        disabled={busyId === orderId(order)}
                        onClick={() => advanceStatus(order, 'picked_up')}
                      >
                        استلمت الطلب من المتجر
                      </button>
                    </div>
                  )}
                  {order.status === 'picked_up' && (
                    <div className="actions">
                      <button
                        type="button"
                        disabled={busyId === orderId(order)}
                        onClick={() => advanceStatus(order, 'on_the_way')}
                      >
                        أنا في الطريق للعميل
                      </button>
                    </div>
                  )}
                  {order.status === 'on_the_way' && (
                    <DeliveryForm
                      order={order}
                      apiRequest={apiRequest}
                      onDelivered={() => {
                        setNotice('تم تأكيد التسليم بنجاح.')
                        loadOrders(true)
                      }}
                    />
                  )}
                </article>
              )
            })}
          </div>}

      <h2 className="section-subtitle">عروض بانتظار ردك</h2>
      {!available && (
        <p className="muted">فعّل «أنا متاح» عشان توصلك عروض جديدة.</p>
      )}
      {loading ? null : offers.length === 0
        ? <div className="empty-state"><p>مفيش عروض حاليًا.</p></div>
        : <div className="orders-grid">
          {offers.map((order) => (
            <article className="order-card" key={orderId(order)}>
              <div className="card-top">
                <span className="order-number">طلب {orderDisplayNumber(order)}</span>
                <span className={`status status-${order.status}`}>{statusLabel(order.status)}</span>
              </div>
              <OfferCountdown offerExpiresAt={order.offerExpiresAt} />
              <h2>{personName(order.merchant, 'المتجر')}</h2>
              <div className="order-detail">
                <span>عنوان التسليم</span>
                <strong>{addressLabel(order.deliveryAddress)}</strong>
              </div>
              <div className="order-total">{orderTotalLabel(order)}</div>
              <div className="actions">
                <button
                  type="button"
                  disabled={busyId === orderId(order) || isOfferExpired(order)}
                  onClick={() => respond(order, 'accept')}
                >
                  قبول الطلب
                </button>
                <button
                  type="button"
                  className="reject"
                  disabled={busyId === orderId(order)}
                  onClick={() => respond(order, 'reject')}
                >
                  رفض
                </button>
              </div>
            </article>
          ))}
        </div>}

      <StatementPanel
        title="كشف حساب اليوم"
        periodType="day"
        buildPath={courierStatementPath}
      />
    </section>
  )
}
