const ALLOWED_LOCATION_FIELDS = new Set([
  "address",
  "city",
  "postalCode",
  "latitude",
  "longitude",
]);

const MAX_ADDRESS_LENGTH = 160;
const MAX_CITY_LENGTH = 80;
const MAX_POSTAL_LENGTH = 20;
const EARTH_RADIUS_KM = 6371;

function stripControlChars(str) {
  let out = "";
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      out += str[i];
    }
  }
  return out;
}

function fail(code, message) {
  return { ok: false, error: { code, message } };
}

function normalizeOptionalText(value, fieldName, maxLength) {
  if (value === undefined || value === null || value === "") {
    return { ok: true, value: undefined };
  }
  if (typeof value !== "string") {
    return fail("INVALID_LOCATION", `location.${fieldName} must be a string.`);
  }
  const cleaned = stripControlChars(value).trim();
  if (!cleaned) {
    return { ok: true, value: undefined };
  }
  if (cleaned.length > maxLength) {
    return fail(
      "INVALID_LOCATION",
      `location.${fieldName} must be at most ${maxLength} characters.`
    );
  }
  return { ok: true, value: cleaned };
}

export function validateLocation(rawLocation) {
  if (rawLocation === undefined) {
    return { ok: true, value: undefined };
  }
  if (rawLocation === null) {
    return { ok: true, value: null };
  }
  if (typeof rawLocation !== "object" || Array.isArray(rawLocation)) {
    return fail("INVALID_LOCATION", "location must be an object or null.");
  }

  for (const key of Object.keys(rawLocation)) {
    if (!ALLOWED_LOCATION_FIELDS.has(key)) {
      return fail(
        "INVALID_LOCATION_FIELD",
        `Unknown location field '${key}'. Allowed fields: address, city, postalCode, latitude, longitude.`
      );
    }
  }

  const addressRes = normalizeOptionalText(rawLocation.address, "address", MAX_ADDRESS_LENGTH);
  if (!addressRes.ok) return addressRes;

  const cityRes = normalizeOptionalText(rawLocation.city, "city", MAX_CITY_LENGTH);
  if (!cityRes.ok) return cityRes;

  const postalRes = normalizeOptionalText(rawLocation.postalCode, "postalCode", MAX_POSTAL_LENGTH);
  if (!postalRes.ok) return postalRes;

  const hasLat = rawLocation.latitude !== undefined && rawLocation.latitude !== null && rawLocation.latitude !== "";
  const hasLng = rawLocation.longitude !== undefined && rawLocation.longitude !== null && rawLocation.longitude !== "";

  if (hasLat !== hasLng) {
    return fail(
      "INCOMPLETE_COORDINATES",
      "location.latitude and location.longitude must be provided together."
    );
  }

  let latitude;
  let longitude;
  if (hasLat && hasLng) {
    if (
      typeof rawLocation.latitude !== "number" ||
      !Number.isFinite(rawLocation.latitude) ||
      typeof rawLocation.longitude !== "number" ||
      !Number.isFinite(rawLocation.longitude)
    ) {
      return fail(
        "INVALID_COORDINATES",
        "location.latitude and location.longitude must be finite numbers."
      );
    }
    if (rawLocation.latitude < -90 || rawLocation.latitude > 90) {
      return fail(
        "INVALID_COORDINATES",
        "location.latitude must be between -90 and 90."
      );
    }
    if (rawLocation.longitude < -180 || rawLocation.longitude > 180) {
      return fail(
        "INVALID_COORDINATES",
        "location.longitude must be between -180 and 180."
      );
    }
    latitude = Number(rawLocation.latitude.toFixed(6));
    longitude = Number(rawLocation.longitude.toFixed(6));
  }

  const normalized = {};
  if (addressRes.value !== undefined) normalized.address = addressRes.value;
  if (cityRes.value !== undefined) normalized.city = cityRes.value;
  if (postalRes.value !== undefined) normalized.postalCode = postalRes.value;
  if (latitude !== undefined) {
    normalized.latitude = latitude;
    normalized.longitude = longitude;
  }

  if (Object.keys(normalized).length === 0) {
    return fail(
      "EMPTY_LOCATION",
      "location must include at least one non-empty field (or omit location / pass null)."
    );
  }

  return { ok: true, value: normalized };
}

export function locationsEqual(a, b) {
  const normA = a || null;
  const normB = b || null;
  if (normA === null && normB === null) return true;
  if (normA === null || normB === null) return false;
  return (
    (normA.address ?? null) === (normB.address ?? null) &&
    (normA.city ?? null) === (normB.city ?? null) &&
    (normA.postalCode ?? null) === (normB.postalCode ?? null) &&
    (normA.latitude ?? null) === (normB.latitude ?? null) &&
    (normA.longitude ?? null) === (normB.longitude ?? null)
  );
}

export function hasValidCoordinates(location) {
  return (
    Boolean(location) &&
    typeof location.latitude === "number" &&
    Number.isFinite(location.latitude) &&
    location.latitude >= -90 &&
    location.latitude <= 90 &&
    typeof location.longitude === "number" &&
    Number.isFinite(location.longitude) &&
    location.longitude >= -180 &&
    location.longitude <= 180
  );
}

function toRadians(deg) {
  return (deg * Math.PI) / 180;
}

/**
 * Great-circle straight-line distance in kilometers between two coordinate pairs.
 * Does NOT represent road distance or travel time.
 */
export function haversineDistanceKm(origin, destination) {
  if (!hasValidCoordinates(origin) || !hasValidCoordinates(destination)) {
    return null;
  }
  const dLat = toRadians(destination.latitude - origin.latitude);
  const dLon = toRadians(destination.longitude - origin.longitude);
  const lat1 = toRadians(origin.latitude);
  const lat2 = toRadians(destination.latitude);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((EARTH_RADIUS_KM * c).toFixed(1));
}
