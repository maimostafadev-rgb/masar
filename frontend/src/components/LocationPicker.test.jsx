import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

const mapState = vi.hoisted(() => ({ handlers: null }))

// Mock map events so these tests do not need a browser map service.
vi.mock('react-leaflet', async () => {
  const React = await import('react')
  return {
    MapContainer: ({ children }) => React.createElement(
      'div',
      {
        'data-testid': 'map',
        onClick: () => mapState.handlers?.click({
          latlng: { lat: 30.1, lng: 31.2 },
        }),
      },
      children
    ),
    Marker: ({ eventHandlers }) => React.createElement(
      'button',
      {
        'data-testid': 'marker',
        onClick: (event) => {
          event.stopPropagation()
          eventHandlers.dragend({
          target: { getLatLng: () => ({ lat: 30.3, lng: 31.4 }) },
          })
        },
      },
      'drag marker'
    ),
    TileLayer: () => null,
    useMapEvents: (handlers) => {
      mapState.handlers = handlers;
      return null;
    },
  }
})

import LocationPicker from './LocationPicker'

afterEach(() => {
  cleanup()
  mapState.handlers = null
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: undefined,
  })
})

describe('LocationPicker', () => {
  it('sets the customer location when the map is clicked', () => {
    const onChange = vi.fn()
    render(<LocationPicker value={null} onChange={onChange} />)

    fireEvent.click(screen.getByTestId('map'))
    expect(onChange).toHaveBeenCalledWith([31.2, 30.1])
  })

  it('updates coordinates when the marker is dragged', () => {
    const onChange = vi.fn()
    render(<LocationPicker value={[31.2, 30.1]} onChange={onChange} />)

    fireEvent.click(screen.getByTestId('marker'))
    expect(onChange).toHaveBeenCalledWith([31.4, 30.3])
  })

  it('uses the device location only after an explicit click', () => {
    const onChange = vi.fn()
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: (success) => success({
          coords: { longitude: 31.5, latitude: 30.5 },
        }),
      },
    })
    render(<LocationPicker value={null} onChange={onChange} />)

    fireEvent.click(screen.getByRole('button', { name: /use this device/i }))
    expect(onChange).toHaveBeenCalledWith([31.5, 30.5])
    expect(screen.getByText(/not the customer's automatically/i)).toBeTruthy()
  })

  it('reports denied or unavailable GPS and keeps manual map selection available', () => {
    const onChange = vi.fn()
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: (_success, error) => error({ code: 1 }),
      },
    })
    render(<LocationPicker value={null} onChange={onChange} />)

    fireEvent.click(screen.getByRole('button', { name: /use this device/i }))
    expect(screen.getByText(/GPS permission or location is unavailable/i)).toBeTruthy()
    fireEvent.click(screen.getByTestId('map'))
    expect(onChange).toHaveBeenCalledWith([31.2, 30.1])
  })

  it('reports when GPS is unavailable', () => {
    render(<LocationPicker value={null} onChange={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /use this device/i }))
    expect(screen.getByText(/GPS is unavailable/i)).toBeTruthy()
  })
})
