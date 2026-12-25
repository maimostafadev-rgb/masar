// اختبارات خريطة التتبع: العلامات بتظهر بس للمواقع الراجعة من الباك إند
// (خصوصية المندوب)، وخط الطريق، وحالة قدم موقع المندوب والوصول المتوقع.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

const mapState = vi.hoisted(() => ({ markers: [], polylines: [] }))

vi.mock('react-leaflet', async () => {
  const React = await import('react')
  return {
    MapContainer: ({ children }) => React.createElement('div', { 'data-testid': 'map' }, children),
    Marker: ({ position, children }) => {
      mapState.markers.push(position)
      return React.createElement('div', { 'data-testid': 'marker' }, children)
    },
    Polyline: ({ positions }) => {
      mapState.polylines.push(positions)
      return null
    },
    Popup: ({ children }) => React.createElement('div', null, children),
    TileLayer: () => null,
    useMap: () => ({ fitBounds: vi.fn(), setView: vi.fn() }),
  }
})

import TrackingMap from './TrackingMap'

afterEach(() => {
  cleanup()
  mapState.markers = []
  mapState.polylines = []
})

describe('TrackingMap', () => {
  it('shows merchant, courier and customer markers with a connecting line', () => {
    render(<TrackingMap tracking={{
      status: 'on_the_way',
      merchantLocation: { coordinates: [31.2, 30.1] },
      courierLocation: { coordinates: [31.25, 30.12] },
      customerLocation: { coordinates: [31.3, 30.15] },
      courierLocationUpdatedAt: new Date().toISOString(),
      etaMinutes: 12,
    }} />)
    expect(screen.getAllByTestId('marker')).toHaveLength(3)
    expect(mapState.polylines[0]).toHaveLength(3)
    expect(screen.getByText(/الوقت المتوقع للوصول: حوالي 12 دقيقة/)).toBeTruthy()
  })

  it('hides the courier marker when the backend does not return it', () => {
    render(<TrackingMap tracking={{
      status: 'preparing',
      merchantLocation: [31.2, 30.1],
      customerLocation: [31.3, 30.15],
    }} />)
    expect(screen.getAllByTestId('marker')).toHaveLength(2)
    expect(screen.queryByText(/موقع المندوب محدّث/)).toBeNull()
  })

  it('warns when the courier location is stale', () => {
    render(<TrackingMap tracking={{
      status: 'picked_up',
      customerLocation: [31.3, 30.15],
      courierLocation: [31.25, 30.12],
      courierLocationUpdatedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    }} />)
    expect(screen.getByText(/قد يكون الموقع قديمًا/)).toBeTruthy()
  })

  it('uses route geometry when provided and handles no locations', () => {
    const { rerender } = render(<TrackingMap tracking={{
      status: 'on_the_way',
      customerLocation: [31.3, 30.15],
      courierLocation: [31.25, 30.12],
      routeGeometry: { type: 'LineString', coordinates: [[31.25, 30.12], [31.28, 30.14], [31.3, 30.15]] },
    }} />)
    expect(mapState.polylines[0]).toHaveLength(3)

    rerender(<TrackingMap tracking={{ status: 'pending' }} />)
    expect(screen.getByText(/الخريطة غير متاحة حاليًا/)).toBeTruthy()
  })
})
