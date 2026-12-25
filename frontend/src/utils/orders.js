// أدوات الطلبات المشتركة: أسماء الحالات بالعربية، الفلوس، شكل ردود القوائم،
// العد التنازلي، مفاتيح منع التكرار، والتحقق من صورة التسليم.
// كلها دوال نقية (بدون شبكة أو خريطة) عشان تتختبر لوحدها بسهولة.

export const ORDER_STATUS_LABELS = {
  pending: 'قيد الانتظار',
  preparing: 'قيد التحضير',
  ready: 'جاهز للاستلام',
  searching_courier: 'جارٍ البحث عن مندوب',
  assigned: 'بانتظار رد المندوب',
  accepted: 'قبل المندوب الطلب',
  rejected: 'رفض المندوب الطلب',
  picked_up: 'استلم المندوب الطلب',
  on_the_way: 'المندوب في الطريق',
  delivered: 'تم التوصيل',
  cancelled: 'ملغي',
}

export const ORDER_STATUS_COLORS = {
  pending: '#b27a32',
  preparing: '#c98a2d',
  ready: '#7a6c2f',
  searching_courier: '#8a6d1f',
  assigned: '#2f6fb2',
  accepted: '#267047',
  rejected: '#a74e3e',
  picked_up: '#1d7a6f',
  on_the_way: '#1457a8',
  delivered: '#1d4b3e',
  cancelled: '#8a958e',
}

export const ACTIVE_COURIER_STATUSES = ['accepted', 'picked_up', 'on_the_way']

export function statusLabel(status) {
  return ORDER_STATUS_LABELS[status] || status || 'غير معروف'
}

export function statusColor(status) {
  return ORDER_STATUS_COLORS[status] || '#65736b'
}

export function orderId(order) {
  return order?._id || order?.id || ''
}

export function orderDisplayNumber(order) {
  if (order?.orderNumber) return String(order.orderNumber)
  const id = String(orderId(order))
  return id ? `#${id.slice(-6).toUpperCase()}` : '—'
}

// الفلوس: الباك إند بيتحول لحقول قروش صحيحة (*Cents) عشان مفيش كسور تضيع.
// الردود القديمة فيها أرقام جنيه عادية، فبنفضّل القروش ونرجع للقديم لو غابت.
export function formatCents(cents) {
  const value = Number(cents)
  if (!Number.isFinite(value)) return '—'
  return `${(value / 100).toFixed(2)} ج.م`
}

export function formatMoneyFields(source, centsKey, plainKey) {
  if (source && Number.isFinite(Number(source[centsKey])) && source[centsKey] != null) {
    return formatCents(source[centsKey])
  }
  const plain = Number(source?.[plainKey])
  return Number.isFinite(plain) && source?.[plainKey] != null
    ? `${plain.toFixed(2)} ج.م`
    : '—'
}

export function orderTotalLabel(order) {
  return formatMoneyFields(order, 'totalCents', 'total')
}

// ردود القوائم شكلها { ok, data: [...], pagination }، والقديمة منها data بس.
// بنقبل الشكلين وشكل data.data المتداخل عشان الواجهة متتكسرش مع أي نسخة.
export function normalizeListResponse(envelope) {
  const data = envelope?.data
  if (Array.isArray(data)) {
    return { items: data, pagination: envelope.pagination || null }
  }
  if (Array.isArray(data?.data)) {
    return { items: data.data, pagination: data.pagination || envelope.pagination || null }
  }
  if (Array.isArray(envelope)) return { items: envelope, pagination: null }
  return { items: [], pagination: envelope?.pagination || null }
}

export function paginationLabel(pagination) {
  if (!pagination) return ''
  const page = pagination.page ?? pagination.currentPage
  const pages = pagination.totalPages ?? pagination.pages
  const total = pagination.total ?? pagination.totalItems ?? pagination.count
  const parts = []
  if (page != null && pages != null) parts.push(`صفحة ${page} من ${pages}`)
  else if (page != null) parts.push(`صفحة ${page}`)
  if (total != null) parts.push(`إجمالي ${total} طلب`)
  return parts.join(' · ')
}

// الثواني المتبقية لانتهاء عرض الطلب على المندوب؛ null لو مفيش مهلة.
export function offerSecondsLeft(offerExpiresAt, now = Date.now()) {
  if (!offerExpiresAt) return null
  const expires = new Date(offerExpiresAt).getTime()
  if (!Number.isFinite(expires)) return null
  return Math.max(0, Math.ceil((expires - now) / 1000))
}

export function formatCountdown(seconds) {
  if (seconds == null) return ''
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return minutes > 0 ? `${minutes}:${String(rest).padStart(2, '0')}` : `${rest} ثانية`
}

// موقع المندوب الأقدم من كده يتعرض للعميل على إنه قديم/غير محدّث.
export const STALE_LOCATION_MS = 2 * 60 * 1000

export function isStaleLocation(updatedAt, now = Date.now()) {
  if (!updatedAt) return false
  const time = new Date(updatedAt).getTime()
  return Number.isFinite(time) && now - time > STALE_LOCATION_MS
}

export function relativeTimeLabel(value, now = Date.now()) {
  if (!value) return ''
  const time = new Date(value).getTime()
  if (!Number.isFinite(time)) return ''
  const seconds = Math.max(0, Math.round((now - time) / 1000))
  if (seconds < 10) return 'الآن'
  if (seconds < 60) return `منذ ${seconds} ثانية`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `منذ ${minutes} دقيقة`
  return new Date(time).toLocaleString('ar-EG')
}

// مفتاح منع تكرار واحد لكل محاولة إنشاء طلب: إعادة المحاولة بنفس المفتاح
// عشان الباك إند ميعملش طلبين، وبعد النجاح أو تغيير جوهري نبدأ مفتاح جديد.
export function createIdempotencyKey(randomUUID) {
  const uuid = typeof randomUUID === 'function'
    ? randomUUID()
    : globalThis.crypto?.randomUUID?.()
  if (uuid) return uuid
  return `masar-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
}

export const DELIVERY_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp']
export const DELIVERY_PHOTO_MAX_BYTES = 5 * 1024 * 1024

export function validateDeliveryPhoto(file) {
  if (!file) return 'اختر صورة إثبات التسليم أولًا.'
  if (!DELIVERY_PHOTO_TYPES.includes(file.type)) {
    return 'نوع الصورة غير مدعوم. استخدم JPEG أو PNG أو WebP.'
  }
  if (file.size > DELIVERY_PHOTO_MAX_BYTES) {
    return 'حجم الصورة أكبر من 5 ميجابايت. اختر صورة أصغر.'
  }
  if (file.size === 0) return 'ملف الصورة فارغ.'
  return ''
}

// بنشيل مقدمة "data:image/jpeg;base64," لأن الـAPI عايز base64 خام بس.
export function dataUrlToBase64(dataUrl) {
  const comma = String(dataUrl).indexOf(',')
  return comma >= 0 ? String(dataUrl).slice(comma + 1) : String(dataUrl)
}

// صيغة الأسبوع ISO (YYYY-Www) اللي بيطلبها كشف التاجر الأسبوعي.
export function isoWeekString(date = new Date()) {
  const target = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()))
  const day = target.getUTCDay() || 7
  target.setUTCDate(target.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1))
  const week = Math.ceil(((target - yearStart) / 86400000 + 1) / 7)
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

export function todayDateString(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function addressLabel(address) {
  if (!address) return 'غير متوفر'
  if (typeof address === 'string') return address
  return [
    address.street,
    address.buildingDetails,
    address.landmark,
    address.area || address.city,
    address.governorate,
  ].filter(Boolean).join('، ') || 'غير متوفر'
}

export function personName(person, fallback) {
  if (!person) return fallback
  if (typeof person === 'string') return person
  return person.name || person.businessName || fallback
}

// ترجمة أخطاء حساب الرسوم وإنشاء الطلب الشائعة لعربي مفهوم. الباك إند
// بيرجع code ثابت للأخطاء المعروفة، والرسالة الإنجليزية الخام مش لازم
// توصل للتاجر. المجهول بيبقى رسالة عامة من غير تفاصيل داخلية.
const MERCHANT_ORDER_ERROR_MESSAGES = {
  ROUTING_BUDGET_NOT_CONFIGURED:
    'حساب رسوم التوصيل بالطريق لسه مش مهيأ على السيرفر. فعّل وضع التجربة المحلي DELIVERY_PRICING_MODE=demo أو اضبط إعدادات خدمة الطرق، وبعدين أعد تشغيل الباك إند.',
  ROUTING_NOT_CONFIGURED:
    'خدمة حساب مسافة الطريق مش مهيأة على السيرفر. فعّل وضع التجربة المحلي أو اضبط مفتاح خدمة الطرق.',
  ROUTING_BUDGET_EXHAUSTED:
    'حد استخدام خدمة حساب الطريق خلص مؤقتًا. استنى شوية وحاول تاني.',
  ROUTING_RATE_LIMITED:
    'طلبات حساب الطريق كتيرة دلوقتي. استنى دقيقة وحاول تاني.',
  ROUTING_TIMEOUT:
    'حساب مسافة الطريق أخد وقت طويل. حاول تاني.',
  ROUTING_UNAVAILABLE:
    'خدمة حساب مسافة الطريق غير متاحة دلوقتي. حاول تاني بعد شوية.',
  ROUTING_FORBIDDEN_OR_QUOTA:
    'خدمة حساب الطريق رفضت الطلب، غالبًا بسبب المفتاح أو حد الاستخدام. راجع إعدادات السيرفر.',
  NO_ROUTABLE_ROUTE:
    'مش لاقيين طريق توصيل للمكان ده. حرّك الدبوس لمكان أوضح على شارع وحاول تاني.',
  DELIVERY_QUOTE_CHANGED:
    'رسوم التوصيل اتغيرت. راجع الرسوم الجديدة وبعدين أكد الطلب.',
}

export function merchantOrderErrorMessage(error) {
  if (error?.code && MERCHANT_ORDER_ERROR_MESSAGES[error.code]) {
    return MERCHANT_ORDER_ERROR_MESSAGES[error.code]
  }
  const message = String(error?.message || '')
  if (/merchant pickup location is not set/i.test(message)) {
    return 'موقع استلام المحل لسه مش محفوظ. اطلب من الأدمن يحفظه قبل إنشاء الطلبات.'
  }
  if (/outside the active Cairo delivery area/i.test(message)) {
    return 'المحل ده برّه نطاق توصيل القاهرة الحالي.'
  }
  if (/quote expired or changed/i.test(message)) {
    return 'عرض رسوم التوصيل انتهى أو اتغير. احسب الرسوم تاني وراجعها قبل التأكيد.'
  }
  if (/too many quote requests/i.test(message)) {
    return 'طلبات حساب الرسوم كتيرة. استنى دقيقة وحاول تاني.'
  }
  if (/internal server error/i.test(message) || Number(error?.status) >= 500) {
    return 'حصل خطأ في السيرفر أثناء حساب الرسوم أو إنشاء الطلب. راجع إعدادات الباك إند وحاول تاني.'
  }
  return message || 'حصل خطأ غير متوقع. حاول تاني.'
}
