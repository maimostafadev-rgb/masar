// منتقي الموقع على الخريطة: المستخدم يضغط أو يسحب الدبوس، أو يستخدم GPS
// الجهاز، وبعدين يؤكد إن العنوان المكتوب يطابق الدبوس.
// حدوده: بيختار إحداثيات بس ويرجعها للأب بـonChange؛ مبيحفظش حاجة بنفسه.
//
// ملحوظة عن تحويل الإحداثيات لعنوان مكتوب (reverse geocode): مش منفذ عمدًا.
// خدمة Nominatim العامة سياستها بتمنع الاستخدام الثقيل/الإكمال التلقائي من
// المتصفح، ومفيش عندنا مفتاح أو وسيط (proxy) خاص بينا يتحمل الحد والخصوصية.
// البديل الآمن: العنوان يفضل مكتوب يدويًا في النموذج، والمستخدم يؤكد بنفسه
// إن الدبوس على نفس العنوان قبل الحفظ/الحساب.
import { useEffect, useRef, useState } from 'react'
import {
  Circle,
  MapContainer,
  Marker,
  TileLayer,
  useMap,
  useMapEvents,
} from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import './maps.css'
import './LocationPicker.css'
import { isValidCoordinates, toLatLng } from '../utils/location'
import {
  CAIRO_VIEWPORT,
  CARTO_ATTRIBUTION,
  CARTO_TILE_URL,
  pinIcon,
} from './mapMarkers'

const selectedIcon = pinIcon('selected')
const GPS_TIMEOUT_MS = 10000
const SELECTED_ZOOM = 16

// الضغط على الخريطة ينقل الدبوس لمكان الضغطة.
// Leaflet بتدي خط العرض الأول، والتطبيق بيخزن خط الطول الأول.
function MapClickHandler({ onPick }) {
  useMapEvents({
    click(event) {
      onPick([event.latlng.lng, event.latlng.lat])
    },
  })
  return null
}

// تحريك الخريطة بيحصل بس لما الأب يطلب صراحة (GPS أو إعادة تمركز) عن طريق
// تغيير flyRequest. تغيير القيمة العادي (ضغط/سحب) مبيحركش الخريطة،
// عشان الشاشة متقفزش تحت إيد المستخدم وهو بيظبط الدبوس.
function MapFlyTo({ flyRequest }) {
  const map = useMap()
  const lastNonce = useRef(0)
  useEffect(() => {
    if (!flyRequest || flyRequest.nonce === lastNonce.current) return
    lastNonce.current = flyRequest.nonce
    map.flyTo(flyRequest.latLng, Math.max(map.getZoom(), SELECTED_ZOOM))
  }, [flyRequest, map])
  return null
}

function gpsErrorMessage(error) {
  if (error?.code === 1) {
    return 'تم رفض إذن الموقع. فعّل الإذن من المتصفح أو حدد المكان يدويًا على الخريطة.'
  }
  if (error?.code === 3) {
    return 'انتهت مهلة تحديد الموقع. حاول تاني أو حدد المكان يدويًا على الخريطة.'
  }
  return 'تعذر تحديد موقع الجهاز حاليًا. حدد المكان يدويًا على الخريطة.'
}

export default function LocationPicker({ value, onChange, label, onAddressConfirm }) {
  const selected = isValidCoordinates(value)
  // مركز البداية بيتثبت مرة واحدة؛ بعد كده الخريطة متتحركش إلا بطلب صريح.
  const [initialCenter] = useState(() => toLatLng(value) || CAIRO_VIEWPORT)
  const [initialZoom] = useState(() => (selected ? SELECTED_ZOOM : 12))
  const [gpsState, setGpsState] = useState('idle') // idle | locating | done | error
  const [gpsError, setGpsError] = useState('')
  const [accuracyMeters, setAccuracyMeters] = useState(null)
  const [flyRequest, setFlyRequest] = useState(null)
  const [addressConfirmed, setAddressConfirmed] = useState(false)

  // أي تحريك للدبوس يلغي تأكيد العنوان السابق، عشان التأكيد يبقى على
  // المكان الحالي فعلًا مش مكان قديم.
  function pick(coordinates) {
    setAddressConfirmed(false)
    onAddressConfirm?.(false)
    onChange(coordinates)
  }

  function requestFlyTo(coordinates) {
    const latLng = toLatLng(coordinates)
    if (latLng) setFlyRequest({ latLng, nonce: Date.now() })
  }

  function useDeviceLocation() {
    setGpsError('')
    if (!navigator.geolocation) {
      setGpsState('error')
      setGpsError('خدمة GPS غير متاحة في هذا المتصفح. حدد المكان يدويًا على الخريطة.')
      return
    }
    setGpsState('locating')
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const coordinates = [coords.longitude, coords.latitude]
        setAccuracyMeters(
          Number.isFinite(coords.accuracy) ? Math.round(coords.accuracy) : null,
        )
        setGpsState('done')
        pick(coordinates)
        requestFlyTo(coordinates)
      },
      (error) => {
        setGpsState('error')
        setGpsError(gpsErrorMessage(error))
      },
      { enableHighAccuracy: true, timeout: GPS_TIMEOUT_MS },
    )
  }

  function confirmAddress() {
    setAddressConfirmed(true)
    onAddressConfirm?.(true)
  }

  return (
    <div className="location-picker" dir="rtl">
      {label && <h3>{label}</h3>}
      <p className="location-hint">
        اضغط على الخريطة أو اسحب الدبوس الأحمر لمكان العنوان بالظبط.
        زر «موقعي الحالي» بيستخدم موقع هذا الجهاز، وهو مش موقع العميل تلقائيًا.
      </p>
      <div className="map-toolbar">
        <button type="button" onClick={useDeviceLocation} disabled={gpsState === 'locating'}>
          {gpsState === 'locating' ? 'جارٍ تحديد الموقع…' : 'موقعي الحالي (GPS)'}
        </button>
        <button
          type="button"
          onClick={() => requestFlyTo(value)}
          disabled={!selected}
        >
          إعادة تمركز على الدبوس
        </button>
      </div>
      {gpsError && <p className="alert error" role="alert">{gpsError}</p>}
      {gpsState === 'done' && accuracyMeters != null && (
        <p className="location-status" role="status">
          تم تحديد موقع الجهاز بدقة تقريبية ±{accuracyMeters} متر.
          راجع الدبوس وحرّكه لو العنوان المطلوب في مكان تاني.
        </p>
      )}
      <MapContainer
        center={initialCenter}
        zoom={initialZoom}
        scrollWheelZoom
        className="masar-map location-map"
      >
        <TileLayer attribution={CARTO_ATTRIBUTION} url={CARTO_TILE_URL} subdomains="abcd" maxZoom={20} />
        <MapClickHandler onPick={pick} />
        <MapFlyTo flyRequest={flyRequest} />
        {selected && accuracyMeters != null && gpsState === 'done' && (
          <Circle
            center={toLatLng(value)}
            radius={accuracyMeters}
            pathOptions={{ color: '#1457a8', weight: 1, fillOpacity: 0.12 }}
          />
        )}
        {selected && (
          <Marker
            position={toLatLng(value)}
            icon={selectedIcon}
            draggable
            eventHandlers={{
              dragend(event) {
                const position = event.target.getLatLng()
                pick([position.lng, position.lat])
              },
            }}
          />
        )}
      </MapContainer>
      <p className={selected ? 'location-status selected' : 'location-status'} role="status">
        {selected
          ? 'تم تحديد الموقع على الخريطة.'
          : 'لسه مفيش موقع محدد. اضغط على الخريطة أو استخدم GPS، وبعدين راجع الدبوس.'}
        {selected && (
          <span className="location-coords" dir="ltr">
            {value[1].toFixed(5)}, {value[0].toFixed(5)}
          </span>
        )}
      </p>
      {selected && (
        <button
          type="button"
          className={addressConfirmed ? 'confirm-address done' : 'confirm-address'}
          onClick={confirmAddress}
          aria-pressed={addressConfirmed}
        >
          {addressConfirmed
            ? 'تم تأكيد أن العنوان المكتوب يطابق الدبوس'
            : 'أؤكد أن العنوان المكتوب يطابق مكان الدبوس'}
        </button>
      )}
    </div>
  )
}
