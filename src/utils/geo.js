/**
 * Geospatial and demographic utility functions
 */

/**
 * Parses coordinates from various formats:
 * - Array: [longitude, latitude] (GeoJSON Point format)
 * - Object: { latitude, longitude } or { lat, lng } or { lati, log }
 * - Object with coordinates: { coordinates: [lng, lat] }
 * Returns [latitude, longitude] as numbers or [null, null] if invalid.
 */
export const parseCoords = (coords) => {
  if (!coords) return [null, null];

  // If array [longitude, latitude] (standard GeoJSON)
  if (Array.isArray(coords)) {
    return [Number(coords[1]), Number(coords[0])]; // [lat, lng]
  }

  // If nested GeoJSON: { type: "Point", coordinates: [lng, lat] }
  if (coords.coordinates) {
    if (Array.isArray(coords.coordinates)) {
      return [Number(coords.coordinates[1]), Number(coords.coordinates[0])];
    }
    return parseCoords(coords.coordinates);
  }

  const lat =
    coords.latitude ??
    coords.lati ??
    coords.lat ??
    coords.coordinates?.latitude ??
    coords.coordinates?.lat ??
    coords.coordinates?.[1];

  const lon =
    coords.longitude ??
    coords.longi ??
    coords.log ??
    coords.lng ??
    coords.coordinates?.longitude ??
    coords.coordinates?.lng ??
    coords.coordinates?.[0];

  const parsedLat = Number(lat);
  const parsedLon = Number(lon);

  if (Number.isFinite(parsedLat) && Number.isFinite(parsedLon)) {
    return [parsedLat, parsedLon];
  }

  return [null, null];
};

/**
 * Calculates straight-line distance in kilometers between two geo coordinates
 * using the Haversine formula.
 */
export const calculateDistanceKm = (coords1, coords2) => {
  if (!coords1 || !coords2) return null;

  const [lat1, lon1] = parseCoords(coords1);
  const [lat2, lon2] = parseCoords(coords2);

  if (
    !Number.isFinite(lat1) ||
    !Number.isFinite(lon1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lon2)
  ) {
    return null;
  }

  const R = 6371; // Earth radius in km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 10) / 10;
};

/**
 * Calculates whole years age from Date of Birth.
 */
export const calculateAge = (dateOfBirth) => {
  if (!dateOfBirth) return null;
  const dob = new Date(dateOfBirth);
  if (isNaN(dob.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - dob.getFullYear();
  const m = now.getMonth() - dob.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < dob.getDate())) {
    age--;
  }
  return age;
};
