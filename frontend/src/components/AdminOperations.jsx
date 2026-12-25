// غرفة عمليات الأدمن: ملخص سريع، فلاتر (حالة/متأخر/بدون مندوب)، خريطة
// الطلبات والمندوبين بألوان الحالة، وإعادة إسناد أو إلغاء إداري.
// الصلاحية: الشاشة دي للأدمن بس من ناحية التوجيه، والباك إند بيتحقق تاني
// في كل طلب — الواجهة مش بديل عن تحقق الخادم.
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  MapContainer,
  Marker,
  Popup,
  TileLayer,
  useMap,
} from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import './maps.css'
import { boundsForLocations, normalizeLocation, toLatLng } from '../utils/location'
import {
  ORDER_STATUS_LABELS,
  addressLabel,
  normalizeListResponse,
  orderDisplayNumber,
  orderId,
  orderTotalLabel,
  paginationLabel,
  personName,
  relativeTimeLabel,
  statusColor,
  statusLabel,
} from '../utils/orders'
import {
  CAIRO_VIEWPORT,
  CARTO_ATTRIBUTION,
  CARTO_TILE_URL,
  pinIcon,
} from './mapMarkers'

const PAGE_LIMIT = 50

// نظبط عرض الخريطة لما مجموعة الطلبات المعروضة تتغير (فلتر/صفحة)،
// مش مع كل تحديث موقع مندوب عشان الخريطة متقفزش أثناء المتابعة.
function FitOrders({ points, fitKey }) {
  const map = useMap()
  useEffect(() => {
    const bounds = boundsForLocations(points.map((point) => point.coordinates))
    if (!bounds) return
    if (points.length === 1) map.setView(toLatLng(points[0].coordinates), 14)
    else map.fitBounds(bounds, { padding: [36, 36] })
    // الاعتماد على مفتاح المجموعة بس مقصود؛ النقاط نفسها بتتحرك.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, map])
  return null
}

function summaryEntries(summary) {
  if (!summary || typeof summary !== 'object') return []
  return [
    ['activeOrders', 'طلبات نشطة', summary.activeOrders],
    ['delayedOrders', 'طلبات متأخرة', summary.delayed],
    ['unassignedOrders', 'بدون مندوب', summary.unassigned],
    ['availableCouriers', 'مندوبون متاحون', summary.couriers?.available],
    ['busyCouriers', 'مندوبون مشغولون', summary.couriers?.busy],
  ].filter(([, , value]) => Number.isFinite(Number(value)))
    .map(([key, label, value]) => ({ key, label, value }))
}

function statusChartEntries(summary) {
  if (!summary?.byStatus || typeof summary.byStatus !== 'object') return []
  return Object.entries(summary.byStatus)
    .filter(([, value]) => Number.isFinite(Number(value)) && Number(value) > 0)
    .map(([status, value]) => ({
      status,
      label: statusLabel(status),
      value: Number(value),
      color: statusColor(status),
    }))
}

// نقطة الخريطة الأساسية لكل طلب: العميل، ولو غابت فالمتجر، ولو غابت
// فالمندوب. علامة مندوب إضافية بتظهر لو مكانه معروف ومختلف.
function orderMapPoints(order) {
  const customer = normalizeLocation(
    order.customerLocation || order.deliveryAddress?.location,
  )
  const merchant = normalizeLocation(order.merchantLocation || order.merchant?.location)
  const courier = normalizeLocation(order.courierLocation)
  const points = []
  const main = customer || merchant || courier
  if (main) points.push({ kind: 'order', coordinates: main, order })
  if (courier && main && courier !== main) {
    points.push({ kind: 'courier', coordinates: courier, order })
  }
  return points
}

export default function AdminOperations({ apiRequest, apiList }) {
  const [summary, setSummary] = useState(null)
  const [orders, setOrders] = useState([])
  const [pagination, setPagination] = useState(null)
  const [status, setStatus] = useState('')
  const [delayedOnly, setDelayedOnly] = useState(false)
  const [unassignedOnly, setUnassignedOnly] = useState(false)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busyId, setBusyId] = useState('')
  const [reassignInputs, setReassignInputs] = useState({})
  const [cancelInputs, setCancelInputs] = useState({})

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    const params = new URLSearchParams({ page: String(page), limit: String(PAGE_LIMIT) })
    if (status) params.set('status', status)
    if (delayedOnly) params.set('delayed', 'true')
    if (unassignedOnly) params.set('unassigned', 'true')
    try {
      const [summaryResult, ordersEnvelope] = await Promise.all([
        apiRequest('/api/admin/operations/summary').catch(() => null),
        apiList(`/api/admin/orders?${params.toString()}`),
      ])
      const { items, pagination: nextPagination } = normalizeListResponse(ordersEnvelope)
      setSummary(summaryResult)
      setOrders(items)
      setPagination(nextPagination)
    } catch (requestError) {
      if (!silent) setError(requestError.message)
    } finally {
      if (!silent) setLoading(false)
    }
  }, [apiList, apiRequest, page, status, delayedOnly, unassignedOnly])

  useEffect(() => { load() }, [load])
  useEffect(() => {
    const intervalId = window.setInterval(() => load(true), 30000)
    return () => window.clearInterval(intervalId)
  }, [load])

  // تغيير أي فلتر يرجعنا لأول صفحة عشان منفضلش في صفحة مبقتش موجودة.
  function changeFilter(setter) {
    return (event) => {
      setter(event.target.type === 'checkbox' ? event.target.checked : event.target.value)
      setPage(1)
    }
  }

  async function reassign(order) {
    const courierId = (reassignInputs[orderId(order)] || '').trim()
    setBusyId(orderId(order))
    setError('')
    setNotice('')
    try {
      // من غير معرف مندوب: الباك إند يختار أقرب مندوب متاح تلقائيًا.
      await apiRequest(`/api/admin/orders/${encodeURIComponent(orderId(order))}/reassign`, {
        method: 'POST',
        body: JSON.stringify(courierId ? { courierId } : {}),
      })
      setNotice(`تمت إعادة إسناد الطلب ${orderDisplayNumber(order)}.`)
      await load(true)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusyId('')
    }
  }

  async function cancel(order) {
    const reason = (cancelInputs[orderId(order)] || '').trim()
    if (!reason) {
      setError('اكتب سبب الإلغاء الإداري أولًا عشان يتوثق مع الطلب.')
      return
    }
    setBusyId(orderId(order))
    setError('')
    setNotice('')
    try {
      await apiRequest(`/api/admin/orders/${encodeURIComponent(orderId(order))}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      })
      setNotice(`تم إلغاء الطلب ${orderDisplayNumber(order)} إداريًا.`)
      await load(true)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusyId('')
    }
  }

  const points = useMemo(() => orders.flatMap(orderMapPoints), [orders])
  const fitKey = orders.map((order) => orderId(order)).join(',')
  const entries = summaryEntries(summary)
  const statusEntries = statusChartEntries(summary)
  const statusChartMax = statusEntries.reduce(
    (maximum, entry) => Math.max(maximum, entry.value),
    0,
  )
  const totalPages = pagination?.totalPages ?? pagination?.pages

  return (
    <section className="dashboard" dir="rtl">
      <div className="section-heading">
        <div>
          <span className="eyebrow">غرفة العمليات</span>
          <h1>متابعة الطلبات والمندوبين</h1>
          <p>فلتر الطلبات المتأخرة أو اللي من غير مندوب، وتابعها على الخريطة.</p>
        </div>
        <button className="refresh-button" type="button" onClick={() => load(false)}>
          تحديث
        </button>
      </div>

      {entries.length > 0 && (
        <div className="summary-grid">
          {entries.map((entry) => (
            <div className="summary-card" key={entry.key}>
              <strong>{entry.value}</strong>
              <span>{entry.label}</span>
            </div>
          ))}
        </div>
      )}

      {statusEntries.length > 0 && (
        <div className="status-chart" dir="rtl" aria-label="رسم بياني لحالات الطلبات">
          <div className="status-chart-heading">
            <h2>توزيع الطلبات حسب الحالة</h2>
            <span>الطلبات النشطة حاليًا</span>
          </div>
          <div className="status-chart-bars">
            {statusEntries.map((entry) => (
              <div className="status-chart-row" key={entry.status}>
                <span className="status-chart-label">{entry.label}</span>
                <div className="status-chart-track" aria-hidden="true">
                  <i
                    style={{
                      width: `${statusChartMax ? (entry.value / statusChartMax) * 100 : 0}%`,
                      background: entry.color,
                    }}
                  />
                </div>
                <strong>{entry.value}</strong>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="ops-filters">
        <label>
          الحالة
          <select value={status} onChange={changeFilter(setStatus)}>
            <option value="">كل الحالات</option>
            {Object.entries(ORDER_STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label className="ops-check">
          <input type="checkbox" checked={delayedOnly} onChange={changeFilter(setDelayedOnly)} />
          المتأخرة فقط
        </label>
        <label className="ops-check">
          <input type="checkbox" checked={unassignedOnly} onChange={changeFilter(setUnassignedOnly)} />
          بدون مندوب فقط
        </label>
      </div>

      {error && <div className="alert error" role="alert">{error}</div>}
      {notice && <div className="alert success" role="status">{notice}</div>}

      {points.length > 0 ? (
        <>
          <MapContainer center={CAIRO_VIEWPORT} zoom={12} className="masar-map ops-map">
            <TileLayer attribution={CARTO_ATTRIBUTION} url={CARTO_TILE_URL} subdomains="abcd" maxZoom={20} />
            <FitOrders points={points} fitKey={fitKey} />
            {points.map((point, index) => (
              <Marker
                key={`${orderId(point.order)}-${point.kind}-${index}`}
                position={toLatLng(point.coordinates)}
                icon={point.kind === 'courier'
                  ? pinIcon('courier', { label: 'مندوب' })
                  : pinIcon('order', {
                    color: statusColor(point.order.status),
                    label: orderDisplayNumber(point.order),
                  })}
              >
                <Popup>
                  <div className="map-popup">
                    <strong>طلب {orderDisplayNumber(point.order)}</strong>
                    <span>{statusLabel(point.order.status)}</span><br />
                    <span>{personName(point.order.merchant, 'المتجر')}</span><br />
                    <span>{addressLabel(point.order.deliveryAddress)}</span>
                    {point.order.courierLocationUpdatedAt && (
                      <><br /><span>موقع المندوب {relativeTimeLabel(point.order.courierLocationUpdatedAt)}</span></>
                    )}
                  </div>
                </Popup>
              </Marker>
            ))}
          </MapContainer>
          <div className="map-legend" aria-label="مفتاح ألوان الحالات">
            {Object.entries(ORDER_STATUS_LABELS).map(([value, label]) => (
              <span key={value}><i style={{ background: statusColor(value) }} />{label}</span>
            ))}
          </div>
        </>
      ) : (
        !loading && <div className="empty-state"><p>لا توجد مواقع معروضة للطلبات الحالية.</p></div>
      )}

      {loading ? <div className="empty-state">جارٍ تحميل الطلبات…</div>
        : orders.length === 0
          ? <div className="empty-state"><p>لا توجد طلبات مطابقة للفلاتر.</p></div>
          : <div className="orders-grid">
            {orders.map((order) => (
              <article className="order-card" key={orderId(order)}>
                <div className="card-top">
                  <span className="order-number">طلب {orderDisplayNumber(order)}</span>
                  <span className={`status status-${order.status}`}>{statusLabel(order.status)}</span>
                </div>
                <h2>{personName(order.merchant, 'المتجر')}</h2>
                <p className="muted">
                  العميل: {personName(order.customer || order.customerDetails, 'غير معروف')}
                </p>
                <div className="order-detail">
                  <span>عنوان التسليم</span>
                  <strong>{addressLabel(order.deliveryAddress)}</strong>
                </div>
                <div className="order-detail">
                  <span>المندوب</span>
                  <strong>
                    {personName(order.courier, '')
                      || order.assignedCourierId
                      || 'بدون مندوب'}
                  </strong>
                </div>
                <div className="order-total">{orderTotalLabel(order)}</div>
                <div className="ops-actions">
                  <input
                    aria-label={`معرف المندوب الجديد للطلب ${orderDisplayNumber(order)}`}
                    placeholder="معرف مندوب (اختياري: تلقائي)"
                    value={reassignInputs[orderId(order)] || ''}
                    onChange={(event) => setReassignInputs((current) => ({
                      ...current,
                      [orderId(order)]: event.target.value,
                    }))}
                  />
                  <button
                    type="button"
                    disabled={busyId === orderId(order)}
                    onClick={() => reassign(order)}
                  >
                    إعادة إسناد
                  </button>
                  <input
                    aria-label={`سبب إلغاء الطلب ${orderDisplayNumber(order)}`}
                    placeholder="سبب الإلغاء الإداري"
                    value={cancelInputs[orderId(order)] || ''}
                    onChange={(event) => setCancelInputs((current) => ({
                      ...current,
                      [orderId(order)]: event.target.value,
                    }))}
                  />
                  <button
                    type="button"
                    className="reject"
                    disabled={busyId === orderId(order)}
                    onClick={() => cancel(order)}
                  >
                    إلغاء إداري
                  </button>
                </div>
              </article>
            ))}
          </div>}

      {pagination && (
        <div className="pagination-bar">
          <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            السابق
          </button>
          <span>{paginationLabel(pagination)}</span>
          <button
            type="button"
            disabled={totalPages != null && page >= totalPages}
            onClick={() => setPage(page + 1)}
          >
            التالي
          </button>
        </div>
      )}
    </section>
  )
}
