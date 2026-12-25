// اختبارات الإحداثيات: ترتيب خط الطول/العرض، توحيد أشكال المواقع الراجعة
// من الـAPI، وخط الطريق وحدود الخريطة.
import { describe, expect, it } from 'vitest'
import {
  boundsForLocations,
  googleMapsNavigationUrl,
  isValidCoordinates,
  normalizeLocation,
  orderRouteLatLngs,
  parsePastedLocation,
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

  it('parses pasted coordinates in latitude-longitude order', () => {
    expect(parsePastedLocation('30.0444, 31.2357'))
      .toEqual({ coordinates: [31.2357, 30.0444], outsideCairo: false })
    expect(parsePastedLocation('  30.0444\n31.2357  ').coordinates)
      .toEqual([31.2357, 30.0444])
    expect(parsePastedLocation('(30.0444;31.2357)').coordinates)
      .toEqual([31.2357, 30.0444])
  })

  it('parses long Google Maps links with embedded coordinates', () => {
    const links = [
      'https://www.google.com/maps/place/Cairo/@30.0444,31.2357,17z',
      'https://www.google.com/maps?q=30.0444,31.2357',
      'https://www.google.com/maps?query=30.0444%2C31.2357',
      'https://maps.google.com/?ll=30.0444,31.2357',
      'https://www.google.com/maps/place/x/data=!3d30.0444!4d31.2357',
    ]
    for (const link of links) {
      expect(parsePastedLocation(link).coordinates).toEqual([31.2357, 30.0444])
    }
  })

  it('extracts the address from a Google Maps place link without coordinates', () => {
    const link = 'https://www.google.com/maps/place/2+Tawfik+Rebat,+Shagret+Mariem,+El+Matareya,+Cairo+Governorate/data=!4m2!3m1!1s0x145815a426560157:0x139092e7067f317e!18m1!1e1?utm_source=mstt_1&entry=gps'
    expect(parsePastedLocation(link)).toEqual({
      address: '2 Tawfik Rebat, Shagret Mariem, El Matareya, Cairo Governorate',
    })
    expect(parsePastedLocation('2 Tawfik Rebat, Shagret Mariem, El Matareya, Cairo'))
      .toEqual({ address: '2 Tawfik Rebat, Shagret Mariem, El Matareya, Cairo' })
  })

  it('warns outside Cairo and explains short links and invalid text', () => {
    expect(parsePastedLocation('31.2001, 29.9187').outsideCairo).toBe(true)
    expect(parsePastedLocation('https://maps.app.goo.gl/abc123'))
      .toEqual({ error: 'short_link' })
    expect(parsePastedLocation('شارع التحرير')).toEqual({ address: 'شارع التحرير' })
    expect(parsePastedLocation('95, 200')).toEqual({ error: 'invalid' })
    expect(parsePastedLocation('   ')).toEqual({ error: 'empty' })
  })
})
