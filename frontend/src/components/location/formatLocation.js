export function formatLocationLabel(location) {
  if (!location || typeof location !== 'object') return ''
  const parts = []
  if (typeof location.address === 'string' && location.address.trim()) {
    parts.push(location.address.trim())
  }
  if (typeof location.city === 'string' && location.city.trim()) {
    parts.push(location.city.trim())
  }
  if (typeof location.postalCode === 'string' && location.postalCode.trim()) {
    parts.push(location.postalCode.trim())
  }
  return parts.join(', ')
}
