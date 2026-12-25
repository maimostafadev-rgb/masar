// اختبارات منتقي الموقع بمحاكاة Leaflet: الضغط والسحب وGPS بالعربية،
// تأكيد العنوان اليدوي، وإن الخريطة متحركش إلا بطلب صريح.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const mapState = vi.hoisted(() => ({ handlers: null, flyTo: vi.fn() }))

// بنحاكي react-leaflet عشان الاختبارات متحتاجش خدمة خرائط حقيقية.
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
      children,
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
      'drag marker',
    ),
    TileLayer: () => null,
    Circle: () => null,
    useMapEvents: (handlers) => {
      mapState.handlers = handlers
      return null
    },
    useMap: () => ({
      flyTo: mapState.flyTo,
      getZoom: () => 13,
    }),
  }
})

import LocationPicker from './LocationPicker'

afterEach(() => {
  cleanup()
  mapState.handlers = null
  mapState.flyTo.mockClear()
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: undefined,
  })
})

describe('LocationPicker', () => {
  it('sets the location when the map is clicked, without moving the map', () => {
    const onChange = vi.fn()
    render(<LocationPicker value={null} onChange={onChange} />)

    fireEvent.click(screen.getByTestId('map'))
    expect(onChange).toHaveBeenCalledWith([31.2, 30.1])
    expect(mapState.flyTo).not.toHaveBeenCalled()
    expect(screen.getByText(/لسه مفيش موقع محدد/)).toBeTruthy()
  })

  it('updates coordinates when the marker is dragged', () => {
    const onChange = vi.fn()
    render(<LocationPicker value={[31.2, 30.1]} onChange={onChange} />)

    fireEvent.click(screen.getByTestId('marker'))
    expect(onChange).toHaveBeenCalledWith([31.4, 30.3])
    expect(mapState.flyTo).not.toHaveBeenCalled()
  })

  it('uses GPS only after an explicit click, shows accuracy, and flies there', () => {
    const onChange = vi.fn()
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: (success) => success({
          coords: { longitude: 31.5, latitude: 30.5, accuracy: 18 },
        }),
      },
    })
    render(<LocationPicker value={null} onChange={onChange} />)

    fireEvent.click(screen.getByRole('button', { name: /موقعي الحالي/ }))
    expect(onChange).toHaveBeenCalledWith([31.5, 30.5])
    expect(screen.getByText(/دقة تقريبية ±18 متر/)).toBeTruthy()
    expect(mapState.flyTo).toHaveBeenCalled()
    expect(screen.getByText(/مش موقع العميل تلقائيًا/)).toBeTruthy()
  })

  it('reports denied GPS in Arabic and keeps manual selection available', () => {
    const onChange = vi.fn()
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: (_success, error) => error({ code: 1 }),
      },
    })
    render(<LocationPicker value={null} onChange={onChange} />)

    fireEvent.click(screen.getByRole('button', { name: /موقعي الحالي/ }))
    expect(screen.getByText(/تم رفض إذن الموقع/)).toBeTruthy()
    fireEvent.click(screen.getByTestId('map'))
    expect(onChange).toHaveBeenCalledWith([31.2, 30.1])
  })

  it('reports when GPS is unavailable', () => {
    render(<LocationPicker value={null} onChange={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /موقعي الحالي/ }))
    expect(screen.getByText(/خدمة GPS غير متاحة/)).toBeTruthy()
  })

  it('lets the user confirm the written address matches the pin', () => {
    const onAddressConfirm = vi.fn()
    render(
      <LocationPicker
        value={[31.2, 30.1]}
        onChange={vi.fn()}
        onAddressConfirm={onAddressConfirm}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /أؤكد أن العنوان/ }))
    expect(onAddressConfirm).toHaveBeenCalledWith(true)
    expect(screen.getByText(/تم تأكيد أن العنوان/)).toBeTruthy()
  })

  it('recenters only when the recenter button is pressed', () => {
    render(<LocationPicker value={[31.2, 30.1]} onChange={vi.fn()} />)
    expect(mapState.flyTo).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /إعادة تمركز/ }))
    expect(mapState.flyTo).toHaveBeenCalledWith([30.1, 31.2], 16)
  })

  it('moves the pin and map when coordinates are pasted', () => {
    const onChange = vi.fn()
    const onAddressConfirm = vi.fn()
    render(
      <LocationPicker
        value={[31.2, 30.1]}
        onChange={onChange}
        onAddressConfirm={onAddressConfirm}
      />,
    )
    const input = screen.getByLabelText(/الصق اللوكيشن/)
    fireEvent.paste(input, {
      clipboardData: { getData: () => '30.0444, 31.2357' },
    })
    expect(onChange).toHaveBeenCalledWith([31.2357, 30.0444])
    expect(onAddressConfirm).toHaveBeenCalledWith(false)
    expect(mapState.flyTo).toHaveBeenCalledWith([30.0444, 31.2357], 16)
    expect(screen.getByText(/تم تحديد المكان الملصوق/)).toBeTruthy()
  })

  it('explains a short link in Arabic and keeps the previous location', () => {
    const onChange = vi.fn()
    render(<LocationPicker value={[31.2, 30.1]} onChange={onChange} />)
    const input = screen.getByLabelText(/الصق اللوكيشن/)
    fireEvent.change(input, { target: { value: 'https://maps.app.goo.gl/abc123' } })
    fireEvent.click(screen.getByRole('button', { name: /تحديد على الخريطة/ }))
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByText(/رابط مختصر/)).toBeTruthy()
    expect(mapState.flyTo).not.toHaveBeenCalled()
  })

  it('geocodes a Google Maps place link address through the backend', async () => {
    const onChange = vi.fn()
    const apiRequest = vi.fn().mockResolvedValue({
      coordinates: [31.312366, 30.124603],
      approximate: true,
      displayName: 'Shagret Mariem, El Matareya, Cairo',
    })
    render(<LocationPicker value={[31.2, 30.1]} onChange={onChange} apiRequest={apiRequest} />)
    const input = screen.getByLabelText(/الصق اللوكيشن/)
    fireEvent.paste(input, {
      clipboardData: {
        getData: () => 'https://www.google.com/maps/place/2+Tawfik+Rebat,+Shagret+Mariem,+El+Matareya,+Cairo+Governorate/data=!4m2!3m1!1s0x145815a426560157:0x139092e7067f317e!18m1!1e1',
      },
    })
    await waitFor(() => expect(onChange).toHaveBeenCalledWith([31.312366, 30.124603]))
    expect(apiRequest).toHaveBeenCalledWith('/api/geocode', {
      method: 'POST',
      body: JSON.stringify({
        address: '2 Tawfik Rebat, Shagret Mariem, El Matareya, Cairo Governorate',
      }),
    })
    expect(screen.getByText(/أقرب مكان معروف/)).toBeTruthy()
  })

  it('keeps the previous location when geocoding fails', async () => {
    const onChange = vi.fn()
    const apiRequest = vi.fn().mockRejectedValue(new Error('مش لاقي العنوان ده على الخريطة.'))
    render(<LocationPicker value={[31.2, 30.1]} onChange={onChange} apiRequest={apiRequest} />)
    const input = screen.getByLabelText(/الصق اللوكيشن/)
    fireEvent.change(input, { target: { value: 'عنوان غير موجود، القاهرة' } })
    fireEvent.click(screen.getByRole('button', { name: /تحديد على الخريطة/ }))
    await waitFor(() => expect(screen.getByText(/مش لاقي العنوان/)).toBeTruthy())
    expect(onChange).not.toHaveBeenCalled()
  })
})
