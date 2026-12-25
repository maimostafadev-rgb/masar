// خريطة تتبع العميل: بتعرض بس المواقع اللي الباك إند رجّعها فعلًا
// (تاجر/مندوب/عميل) — لو موقع المندوب مش موجود في الرد، مفيش علامة له،
// وده مقصود للخصوصية: المندوب بيظهر بس أثناء الاستلام/الطريق.
// الخريطة نفسها ثابتة والتحديث الدوري بيغيّر العلامات بس، من غير إعادة إنشاء.
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  MapContainer,
  Marker,
  Polyline,
  Popup,
  TileLayer,
  useMap,
} from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import './maps.css'
import {
  boundsForLocations,
  normalizeLocation,
  orderRouteLatLngs,
  toLatLng,
} from '../utils/location'
import { isStaleLocation, relativeTimeLabel, statusLabel } from '../utils/orders'
import {
  CAIRO_VIEWPORT,
  CARTO_ATTRIBUTION,
  CARTO_TILE_URL,
  MARKER_KINDS,
  pinIcon,
} from './mapMarkers'

const ICONS = {
  merchant: pinIcon('merchant'),
  courier: pinIcon('courier'),
  customer: pinIcon('customer'),
}
const POINT_ORDER = ['merchant', 'courier', 'customer']

// بنظبط حدود الخريطة أول مرة، ولما مجموعة النقاط تتغير (مثلًا المندوب ظهر
// أو اختفى). تحرك المندوب العادي كل تحديث مبيحركش الخريطة تحت عين العميل؛
// زر إعادة التمركز هو اللي يرجّع العرض لكل النقاط وقت ما العميل يطلب.
function FitBounds({ locations, fitNonce }) {
  const map = useMap()
  const lastKey = useRef('')
  const bounds = boundsForLocations(locations)
  const compositionKey = locations.map((entry) => entry.kind).join(',')

  useEffect(() => {
    if (!bounds) return
    const key = `${compositionKey}:${fitNonce}`
    if (key === lastKey.current) return
    lastKey.current = key
    if (locations.length === 1) {
      map.setView(toLatLng(locations[0].coordinates), 15)
    } else {
      map.fitBounds(bounds, { padding: [36, 36] })
    }
    // bounds بيتغير مع كل تحرك للمندوب، فبنعتمد على تركيبة النقاط وطلب
    // إعادة التمركز بس، مش على الإحداثيات نفسها.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compositionKey, fitNonce, map])
  return null
}

export default function TrackingMap({ tracking }) {
  const [fitNonce, setFitNonce] = useState(0)
  const locations = useMemo(() => {
    const raw = {
      merchant: tracking?.merchantLocation,
      courier: tracking?.courierLocation,
      customer: tracking?.customerLocation,
    }
    return POINT_ORDER
      .map((kind) => ({ kind, coordinates: normalizeLocation(raw[kind]) }))
      .filter((entry) => entry.coordinates)
  }, [tracking])

  // خط الطريق الحقيقي لو الباك إند بعته، وإلا خط مستقيم بين النقاط المتاحة
  // كتوضيح للاتجاه بس — مش مسار قيادة فعلي.
  const routePoints = orderRouteLatLngs(tracking)
  const linePoints = routePoints.length > 1
    ? routePoints
    : locations.map((entry) => toLatLng(entry.coordinates))

  if (!locations.length) {
    return (
      <div className="empty-state" dir="rtl">
        <h2>الخريطة غير متاحة حاليًا</h2>
        <p>لسه مفيش مواقع معروضة لهذا الطلب. حالة الطلب فوق محدثة دائمًا.</p>
      </div>
    )
  }

  const courierStale = isStaleLocation(tracking.courierLocationUpdatedAt)
  const hasCourier = locations.some((entry) => entry.kind === 'courier')

  return (
    <div dir="rtl">
      <div className="map-toolbar">
        <button type="button" onClick={() => setFitNonce((nonce) => nonce + 1)}>
          إعادة تمركز الخريطة
        </button>
      </div>
      <MapContainer
        center={toLatLng(locations[0].coordinates) || CAIRO_VIEWPORT}
        zoom={13}
        scrollWheelZoom={false}
        className="masar-map tracking-map"
      >
        <TileLayer attribution={CARTO_ATTRIBUTION} url={CARTO_TILE_URL} subdomains="abcd" maxZoom={20} />
        <FitBounds locations={locations} fitNonce={fitNonce} />
        {linePoints.length > 1 && (
          <Polyline
            positions={linePoints}
            pathOptions={{
              color: '#1d4b3e',
              weight: 4,
              opacity: 0.75,
              dashArray: routePoints.length > 1 ? undefined : '6 8',
            }}
          />
        )}
        {locations.map((entry) => (
          <Marker
            key={entry.kind}
            position={toLatLng(entry.coordinates)}
            icon={ICONS[entry.kind]}
          >
            <Popup>
              <div className="map-popup">
                <strong>{MARKER_KINDS[entry.kind].label}</strong>
                {entry.kind === 'courier' && tracking.courierLocationUpdatedAt
                  ? `آخر تحديث للموقع: ${relativeTimeLabel(tracking.courierLocationUpdatedAt)}`
                  : statusLabel(tracking.status)}
              </div>
            </Popup>
          </Marker>
        ))}
      </MapContainer>
      <div className="map-legend" aria-label="مفتاح الخريطة">
        {locations.map((entry) => (
          <span key={entry.kind}>
            <i style={{ background: MARKER_KINDS[entry.kind].color }} />
            {MARKER_KINDS[entry.kind].label}
          </span>
        ))}
      </div>
      {hasCourier && tracking.courierLocationUpdatedAt && (
        <p className="location-status" role="status">
          موقع المندوب محدّث {relativeTimeLabel(tracking.courierLocationUpdatedAt)}
          {courierStale ? ' — قد يكون الموقع قديمًا لأن التحديث توقف مؤقتًا.' : '.'}
        </p>
      )}
      {Number.isFinite(Number(tracking.etaMinutes)) && tracking.etaMinutes != null && (
        <p className="location-status" role="status">
          الوقت المتوقع للوصول: حوالي {Math.round(Number(tracking.etaMinutes))} دقيقة.
        </p>
      )}
    </div>
  )
}
