const { HttpError } = require('../utils/httpError');
const { validateCoordinates } = require('../utils/location');

const DIRECTIONS_ENDPOINT =
  'https://api.heigit.org/openrouteservice/v2/directions/driving-car';
const REQUEST_TIMEOUT_MS = 10000;

function safeProviderCode(payload) {
  const code = payload?.error?.code;
  if (typeof code === 'number' && Number.isFinite(code)) return code;
  if (typeof code === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(code)) return code;
  return undefined;
}

async function getRoadRoute(
  from,
  to,
  {
    apiKey = process.env.OPENROUTESERVICE_API_KEY,
    fetchImpl = globalThis.fetch,
    timeoutMs = REQUEST_TIMEOUT_MS,
  } = {}
) {
  const origin = validateCoordinates(from, 'Store pickup');
  const destination = validateCoordinates(to, 'Delivery');

  if (typeof apiKey !== 'string' || !apiKey.trim()) {
    const error = new HttpError(
      503,
      'Road distance is temporarily unavailable. Please try again later.'
    );
    error.code = 'ROUTING_NOT_CONFIGURED';
    throw error;
  }
  if (typeof fetchImpl !== 'function') {
    throw new HttpError(503, 'Road distance is temporarily unavailable. Please try again later.');
  }

  let response;
  try {
    response = await fetchImpl(DIRECTIONS_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        coordinates: [origin, destination],
        instructions: false,
        geometry: 'geojson',
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    // Return a safe error instead of exposing provider or network details.
    const routingError = new HttpError(
      503,
      'Road distance could not be calculated. Please retry shortly.'
    );
    routingError.code = error.name === 'TimeoutError' || error.name === 'AbortError'
      ? 'ROUTING_TIMEOUT'
      : 'ROUTING_UNAVAILABLE';
    throw routingError;
  }

  let bodyText;
  try {
    bodyText = await response.text();
  } catch (error) {
    console.error('OpenRouteService response could not be read:', {
      status: response.status,
      errorName: error.name,
    });
    throw new HttpError(
      503,
      'Road distance could not be calculated. Please retry shortly.'
    );
  }

  let payload;
  try {
    payload = JSON.parse(bodyText);
  } catch {
    console.error('OpenRouteService returned invalid JSON:', {
      status: response.status,
    });
    throw new HttpError(
      503,
      'Road distance could not be calculated. Please retry shortly.'
    );
  }

  if (!response.ok) {
    const providerCode = safeProviderCode(payload);
    console.error('OpenRouteService request failed:', {
      status: response.status,
      ...(providerCode !== undefined ? { providerCode } : {}),
    });
    if (response.status === 404 || payload?.error?.code === 2010) {
      const error = new HttpError(
        422,
        'No road route was found for this location. Adjust the delivery marker and try again.'
      );
      error.code = 'NO_ROUTABLE_ROUTE';
      throw error;
    }
    const error = new HttpError(
      503,
      'Road distance is temporarily unavailable. Please try again later.'
    );
    error.code = response.status === 403
      ? 'ROUTING_FORBIDDEN_OR_QUOTA'
      : response.status === 429
        ? 'ROUTING_RATE_LIMITED'
        : 'ROUTING_UNAVAILABLE';
    throw error;
  }

  if (Array.isArray(payload?.routes) && payload.routes.length === 0) {
    const error = new HttpError(
      422,
      'No road route was found for this location. Adjust the delivery marker and try again.'
    );
    error.code = 'NO_ROUTABLE_ROUTE';
    throw error;
  }

  const distanceMeters = payload?.routes?.[0]?.summary?.distance;
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0) {
    console.error('OpenRouteService returned an invalid route response:', {
      status: response.status,
      routeCount: Array.isArray(payload?.routes) ? payload.routes.length : null,
    });
    throw new HttpError(
      503,
      'Road distance could not be calculated. Please retry shortly.'
    );
  }

  const durationSeconds = payload?.routes?.[0]?.summary?.duration;
  const geometry = payload?.routes?.[0]?.geometry;
  return {
    distanceMeters,
    durationSeconds: Number.isFinite(durationSeconds) && durationSeconds >= 0
      ? durationSeconds
      : null,
    geometry: geometry?.type === 'LineString' && Array.isArray(geometry.coordinates)
      ? geometry
      : null,
  };
}

module.exports = {
  DIRECTIONS_ENDPOINT,
  getRoadRoute,
  getRoadDistance: async (...args) => {
    const route = await getRoadRoute(...args)
    return route.distanceMeters
  },
};
