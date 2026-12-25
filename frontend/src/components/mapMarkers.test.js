// اختبار بلاطات الخريطة: لازم مصدر مجاني من غير API key، مع نسبة
// OpenStreetMap، عشان الخريطة متظهرش API KEY REQUIRED.
import { describe, expect, it } from 'vitest'
import { MAP_ATTRIBUTION, MAP_TILE_URL } from './mapMarkers'

describe('map tiles', () => {
  it('uses standard OpenStreetMap tiles without an API key', () => {
    expect(MAP_TILE_URL).toBe('https://tile.openstreetmap.org/{z}/{x}/{y}.png')
    expect(MAP_TILE_URL).not.toMatch(/cartocdn|api[_-]?key/i)
    expect(MAP_ATTRIBUTION).toMatch(/OpenStreetMap/)
  })
})
