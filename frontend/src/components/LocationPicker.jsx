// منتقي الموقع على الخريطة: المستخدم يضغط أو يسحب الدبوس، أو يستخدم GPS
// الجهاز، أو يلصق إحداثيات/رابط Google Maps طويل، وبعدين يؤكد إن العنوان
// المكتوب يطابق الدبوس.
// حدوده: بيختار إحداثيات بس ويرجعها للأب بـonChange؛ مبيحفظش حاجة بنفسه.
//
// تحويل العنوان الملصوق لإحداثيات بيحصل في الباك إند عبر Nominatim مع كاش
// وحد استخدام، ومفيش بحث أثناء الكتابة احترامًا لسياسة الخدمة المجانية.
// النتيجة قد تكون تقريبية، فالمستخدم لازم يراجع الدبوس ويؤكد العنوان بنفسه.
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
import { isValidCoordinates, parsePastedLocation, toLatLng } from '../utils/location'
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

export default function LocationPicker({ value, onChange, label, onAddressConfirm, apiRequest }) {
  const selected = isValidCoordinates(value)
  // مركز البداية بيتثبت مرة واحدة؛ بعد كده الخريطة متتحركش إلا بطلب صريح.
  const [initialCenter] = useState(() => toLatLng(value) || CAIRO_VIEWPORT)
  const [initialZoom] = useState(() => (selected ? SELECTED_ZOOM : 12))
  const [gpsState, setGpsState] = useState('idle') // idle | locating | done | error
  const [gpsError, setGpsError] = useState('')
  const [accuracyMeters, setAccuracyMeters] = useState(null)
  const [flyRequest, setFlyRequest] = useState(null)
  const [addressConfirmed, setAddressConfirmed] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [pasteState, setPasteState] = useState(null) // { kind: 'success'|'error', message }
  const [geocoding, setGeocoding] = useState(false)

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

  // لصق لوكيشن: الإحداثيات بتتحل محليًا، ولينك place أو العنوان المكتوب
  // بيتبعت للباك إند يحوّله لإحداثيات. النجاح يحرك الدبوس والخريطة ويلغي
  // تأكيد العنوان السابق، والفشل يسيب الموقع الحالي ويشرح السبب بالعربي.
  async function applyPastedLocation(text) {
    const result = parsePastedLocation(text)
    if (result.error) {
      const messages = {
        empty: 'الصق الإحداثيات أو رابط اللوكيشن الأول.',
        short_link: 'ده رابط مختصر ومش باين مكانه. افتحه وانسخ الرابط الكامل أو الإحداثيات والصقها هنا.',
        invalid: 'مش قادر أقرأ اللوكيشن ده. الصق إحداثيات زي 30.0444, 31.2357 أو رابط Google Maps كامل أو عنوان واضح.',
      }
      setPasteState({ kind: 'error', message: messages[result.error] })
      return
    }
    if (result.address) {
      if (!apiRequest) {
        setPasteState({ kind: 'error', message: 'تحويل العنوان غير متاح في الشاشة دي. حدد المكان يدويًا على الخريطة.' })
        return
      }
      setGeocoding(true)
      setPasteState({ kind: 'success', message: 'جارٍ البحث عن العنوان على الخريطة…' })
      try {
        const geocoded = await apiRequest('/api/geocode', {
          method: 'POST',
          body: JSON.stringify({ address: result.address }),
        })
        if (!isValidCoordinates(geocoded?.coordinates)) throw new Error('رد تحديد العنوان غير مفهوم.')
        pick(geocoded.coordinates)
        requestFlyTo(geocoded.coordinates)
        setPasteState({
          kind: 'success',
          message: geocoded.approximate
            ? 'تم تحديد أقرب مكان معروف للعنوان، وقد يكون تقريبيًا. راجع الدبوس وحرّكه لو العنوان المطلوب في مكان تاني.'
            : 'تم تحديد العنوان على الخريطة. راجع الدبوس وأكد العنوان.',
        })
      } catch (error) {
        setPasteState({
          kind: 'error',
          message: error?.message || 'تعذر تحديد العنوان. حدد المكان يدويًا على الخريطة.',
        })
      } finally {
        setGeocoding(false)
      }
      return
    }
    pick(result.coordinates)
    requestFlyTo(result.coordinates)
    setPasteState({
      kind: 'success',
      message: result.outsideCairo
        ? 'تم تحديد المكان على الخريطة، بس شكله برّه القاهرة. راجع الدبوس قبل ما تكمل.'
        : 'تم تحديد المكان الملصوق على الخريطة. راجع الدبوس وأكد العنوان.',
    })
  }

  function handlePaste(event) {
    const text = event.clipboardData?.getData('text') || ''
    if (!text.trim()) return
    setPasteText(text)
    applyPastedLocation(text)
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
      <div className="location-paste">
        <label htmlFor="location-paste-input">الصق اللوكيشن أو الإحداثيات أو العنوان</label>
        <div className="location-paste-row">
          <input
            id="location-paste-input"
            type="text"
            dir="ltr"
            value={pasteText}
            onChange={(event) => setPasteText(event.target.value)}
            onPaste={handlePaste}
            placeholder="30.0444, 31.2357 أو رابط Google Maps أو عنوان"
          />
          <button type="button" disabled={geocoding} onClick={() => applyPastedLocation(pasteText)}>
            {geocoding ? 'جارٍ التحديد…' : 'تحديد على الخريطة'}
          </button>
        </div>
        {pasteState && (
          <p
            className={pasteState.kind === 'error' ? 'alert error' : 'location-status selected'}
            role={pasteState.kind === 'error' ? 'alert' : 'status'}
          >
            {pasteState.message}
          </p>
        )}
      </div>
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
