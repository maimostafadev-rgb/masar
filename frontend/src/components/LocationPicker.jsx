import { useState } from 'react'
import L from 'leaflet'
import {
  MapContainer,
  Marker,
  TileLayer,
  useMapEvents,
} from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import './LocationPicker.css'
import markerIconUrl from 'leaflet/dist/images/marker-icon.png'
import markerIconRetinaUrl from 'leaflet/dist/images/marker-icon-2x.png'
import markerShadowUrl from 'leaflet/dist/images/marker-shadow.png'
import { isValidCoordinates } from '../utils/location'

// This is only the initial map viewport; no customer coordinate is selected or saved.
const cairoViewport = [30.0444, 31.2357];
const markerIcon = new L.Icon({
  iconUrl: markerIconUrl,
  iconRetinaUrl: markerIconRetinaUrl,
  shadowUrl: markerShadowUrl,
  iconSize: [25, 41],
  iconAnchor: [12, 41],
});

function MapClickHandler({ onChange }) {
  useMapEvents({
    click(event) {
      // Leaflet reports latitude first, while the app stores longitude first.
      onChange([event.latlng.lng, event.latlng.lat]);
    },
  });
  return null;
}

export default function LocationPicker({ value, onChange, label }) {
  const [gpsError, setGpsError] = useState('');
  const selected = isValidCoordinates(value);
  const center = selected ? [value[1], value[0]] : cairoViewport;

  function useDeviceLocation() {
    setGpsError('');
    if (!navigator.geolocation) {
      setGpsError('GPS is unavailable. Select the customer location on the map.');
      return;
    }

    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        onChange([coords.longitude, coords.latitude]);
        setGpsError('');
      },
      () => {
        setGpsError('GPS permission or location is unavailable. Select manually on the map.');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  function moveMarker(event) {
    const position = event.target.getLatLng();
    onChange([position.lng, position.lat]);
  }

  return <div className="location-picker">
    {label && <h3>{label}</h3>}
    <p className="location-hint">
      GPS uses this device's location, not the customer's automatically. Move or place the marker at the customer's address.
    </p>
    <button className="refresh-button location-gps-button" type="button" onClick={useDeviceLocation}>
      Use this device's location
    </button>
    {gpsError && <p className="alert error" role="status">{gpsError}</p>}
    <MapContainer center={center} zoom={selected ? 16 : 12} scrollWheelZoom className="location-map">
      <TileLayer
        attribution={'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a> | Routing by <a href="https://openrouteservice.org/">openrouteservice</a>'}
        url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      <MapClickHandler onChange={onChange} />
      {selected && <Marker
        position={[value[1], value[0]]}
        icon={markerIcon}
        draggable
        eventHandlers={{ dragend: moveMarker }}
      />}
    </MapContainer>
    <p className={selected ? 'location-status selected' : 'location-status'} role="status">
      {selected
        ? `Location selected: ${value[1].toFixed(6)}, ${value[0].toFixed(6)}`
        : 'No delivery location selected. Click the map or use GPS, then verify the marker.'}
    </p>
  </div>
}
