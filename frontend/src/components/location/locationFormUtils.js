export function createEmptyLocationForm() {
  return {
    address: '',
    city: '',
    postalCode: '',
    latitude: '',
    longitude: '',
  }
}

export function locationToFormState(location) {
  if (!location || typeof location !== 'object') {
    return createEmptyLocationForm()
  }
  return {
    address: location.address || '',
    city: location.city || '',
    postalCode: location.postalCode || '',
    latitude: location.latitude !== undefined ? String(location.latitude) : '',
    longitude: location.longitude !== undefined ? String(location.longitude) : '',
  }
}

export function buildLocationPayload(formState) {
  const address = (formState?.address || '').trim()
  const city = (formState?.city || '').trim()
  const postalCode = (formState?.postalCode || '').trim()
  const rawLat = String(formState?.latitude ?? '').trim()
  const rawLng = String(formState?.longitude ?? '').trim()

  const hasLat = rawLat !== ''
  const hasLng = rawLng !== ''
  if (hasLat !== hasLng) {
    return {
      ok: false,
      error: 'Please enter both latitude and longitude, or leave both blank.',
    }
  }

  const payload = {}
  if (address) payload.address = address
  if (city) payload.city = city
  if (postalCode) payload.postalCode = postalCode

  if (hasLat && hasLng) {
    const lat = Number(rawLat)
    const lng = Number(rawLng)
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      return { ok: false, error: 'Latitude must be a number between -90 and 90.' }
    }
    if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
      return { ok: false, error: 'Longitude must be a number between -180 and 180.' }
    }
    payload.latitude = lat
    payload.longitude = lng
  }

  if (Object.keys(payload).length === 0) {
    return { ok: true, value: null }
  }
  return { ok: true, value: payload }
}
