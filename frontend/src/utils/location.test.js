// اختبارات الإحداثيات: ترتيب خط الطول/العرض، توحيد أشكال المواقع الراجعة
// من الـAPI، وخط الطريق وحدود الخريطة.
import { describe, expect, it } from 'vitest'
import {
  boundsForLocations,
  googleMapsNavigationUrl,
  isValidCoordinates,
  normalizeLocation,
  orderRouteLatLngs,
  toLatLng,
} from './location'

describe('location helpers', () => {
  it('creates a Google Maps URL in latitude-longitude order', () => {
    expect(googleMapsNavigationUrl([31.2357, 30.0444]))
      .toBe('https://www.google.com/maps?q=30.0444,31.2357')
  })

  it('does not create a navigation URL for invalid coordinates', () => {
    expect(googleMapsNavigationUrl(null)).toBeNull()
    expect(googleMapsNavigationUrl([31, 91])).toBeNull()
    expect(isValidCoordinates([31, 30])).toBe(true)
    expect(isValidCoordinates(['31', 30])).toBe(false)
  })

  it('normalizes every API location shape to [lng, lat]', () => {
    expect(normalizeLocation([31.2, 30.1])).toEqual([31.2, 30.1])
    expect(normalizeLocation({ type: 'Point', coordinates: [31.2, 30.1] }))
      .toEqual([31.2, 30.1])
    expect(normalizeLocation({ lng: 31.2, lat: 30.1 })).toEqual([31.2, 30.1])
    expect(normalizeLocation({ longitude: 31.2, latitude: 30.1 }))
      .toEqual([31.2, 30.1])
    expect(normalizeLocation({ coordinates: [200, 30] })).toBeNull()
    expect(normalizeLocation(null)).toBeNull()
    expect(toLatLng([31.2, 30.1])).toEqual([30.1, 31.2])
  })

  it('extracts route geometry and map bounds', () => {
    const tracking = {
      routeGeometry: {
        type: 'LineString',
        coordinates: [[31.2, 30.1], [31.3, 30.2]],
      },
    }
    expect(orderRouteLatLngs(tracking)).toEqual([[30.1, 31.2], [30.2, 31.3]])
    expect(orderRouteLatLngs({})).toEqual([])
    expect(boundsForLocations([[31.2, 30.1], [31.4, 29.9]]))
      .toEqual([[29.9, 31.2], [30.1, 31.4]])
    expect(boundsForLocations([null])).toBeNull()
  })
})
