import { describe, expect, it } from 'vitest'
import {
  googleMapsNavigationUrl,
  isValidCoordinates,
} from './location'

// Check coordinate ordering before the URL is handed to an external map.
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
})
