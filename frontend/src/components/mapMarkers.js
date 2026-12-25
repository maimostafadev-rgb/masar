// علامات الخريطة وبلاطات الأساس المشتركة بين كل الخرائط.
// بلاطات CARTO الفاتحة أوضح من شكل OSM الافتراضي ومجانية بشرط ذكر المصدر،
// فلازم ننسب OpenStreetMap وCARTO معًا في كل خريطة.
import L from 'leaflet'
export const CARTO_TILE_URL =
  'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png'
export const CARTO_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>'

// القاهرة مجرد منظر بداية للخريطة لما لسه مفيش موقع مختار،
// وممنوع تتسجل كموقع عميل أو تاجر.
export const CAIRO_VIEWPORT = [30.0444, 31.2357]

const GLYPHS = {
  // رسومات SVG بسيطة بالأبيض: محل، بيت، سكوتر، دبوس، صندوق.
  merchant: '<path d="M4 10l1.2-4h13.6L20 10a2.6 2.6 0 0 1-5.2 0 2.6 2.6 0 0 1-5.6 0A2.6 2.6 0 0 1 4 10zm1 2.2V20h14v-7.8a4 4 0 0 1-2.6.9 4 4 0 0 1-4.4-1.6 4 4 0 0 1-4.4 1.6A4 4 0 0 1 5 12.2z"/>',
  customer: '<path d="M12 3l9 8h-3v9h-4v-6H10v6H6v-9H3z"/>',
  courier: '<path d="M19.4 5.6a2.4 2.4 0 0 0-3.4 0L13 8.6V11h3.6l-2 4H9.2L7.4 9.4A2 2 0 0 0 5.5 8H3v2h2.1l1.7 5.6A3.4 3.4 0 1 0 10 19h4.2a3.4 3.4 0 1 0 3.2-4.4l2.2-4.4V8l1.2-1.2a2.4 2.4 0 0 0-1.2-1.2zM6.5 20a1.8 1.8 0 1 1 0-3.6 1.8 1.8 0 0 1 0 3.6zm11 0a1.8 1.8 0 1 1 0-3.6 1.8 1.8 0 0 1 0 3.6z"/>',
  pin: '<circle cx="12" cy="10" r="3.4"/>',
  order: '<path d="M12 2l9 5v10l-9 5-9-5V7zm0 2.3L5.8 7.7 12 11.1l6.2-3.4zM5 9.5v6.2l6 3.3v-6.2zm14 0l-6 3.3v6.2l6-3.3z"/>',
}

export const MARKER_KINDS = {
  merchant: { color: '#b27a32', label: 'التاجر' },
  customer: { color: '#1d4b3e', label: 'العميل' },
  courier: { color: '#1457a8', label: 'المندوب' },
  selected: { color: '#c0392b', label: 'الموقع المحدد' },
  order: { color: '#65736b', label: 'طلب' },
}

// دبوس واضح على شكل قطرة جواه رسمة وتحته اسم بالعربية، بدل علامة Leaflet
// الزرقاء الافتراضية. خيار color بيغيّر اللون (بيستخدم لألوان حالات الطلبات
// في خريطة العمليات).
export function pinIcon(kind = 'pin', { color, label } = {}) {
  const preset = MARKER_KINDS[kind] || MARKER_KINDS.order
  const pinColor = color || preset.color
  const caption = label ?? preset.label
  const glyph = GLYPHS[kind] || GLYPHS.pin
  return L.divIcon({
    className: 'masar-pin-wrap',
    html: `<div class="masar-pin" style="--pin-color:${pinColor}">
      <span class="masar-pin-body"><svg viewBox="0 0 24 24" aria-hidden="true">${glyph}</svg></span>
      ${caption ? `<span class="masar-pin-label">${caption}</span>` : ''}
    </div>`,
    iconSize: [44, 56],
    iconAnchor: [22, 44],
    popupAnchor: [0, -42],
  })
}
