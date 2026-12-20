import './LocationFields.css'

function LocationFields({ idPrefix, value, onChange, disabled = false }) {
  function handleFieldChange(field, rawValue) {
    onChange({
      ...value,
      [field]: rawValue,
    })
  }

  return (
    <fieldset className="location-fields-fieldset" disabled={disabled}>
      <legend className="location-fields-legend">Location (Optional)</legend>
      <p className="location-fields-note">
        Enter a public facility or locality only — do not enter private residential
        addresses. Coordinates are optional and must be supplied together.
      </p>

      <div className="location-fields-grid">
        <label
          className="location-fields-item location-fields-wide"
          htmlFor={`${idPrefix}-address`}
        >
          Address / Locality
          <input
            id={`${idPrefix}-address`}
            type="text"
            maxLength={160}
            value={value.address}
            onChange={(e) => handleFieldChange('address', e.target.value)}
            placeholder="e.g., Community Hall, Civil Lines"
          />
        </label>

        <label className="location-fields-item" htmlFor={`${idPrefix}-city`}>
          City
          <input
            id={`${idPrefix}-city`}
            type="text"
            maxLength={80}
            value={value.city}
            onChange={(e) => handleFieldChange('city', e.target.value)}
            placeholder="e.g., Jaipur"
          />
        </label>

        <label className="location-fields-item" htmlFor={`${idPrefix}-postal`}>
          Postal Code
          <input
            id={`${idPrefix}-postal`}
            type="text"
            maxLength={20}
            value={value.postalCode}
            onChange={(e) => handleFieldChange('postalCode', e.target.value)}
            placeholder="e.g., 302006"
          />
        </label>

        <label className="location-fields-item" htmlFor={`${idPrefix}-lat`}>
          Latitude (-90 to 90)
          <input
            id={`${idPrefix}-lat`}
            type="number"
            step="any"
            min="-90"
            max="90"
            value={value.latitude}
            onChange={(e) => handleFieldChange('latitude', e.target.value)}
            placeholder="e.g., 26.9124"
          />
        </label>

        <label className="location-fields-item" htmlFor={`${idPrefix}-lng`}>
          Longitude (-180 to 180)
          <input
            id={`${idPrefix}-lng`}
            type="number"
            step="any"
            min="-180"
            max="180"
            value={value.longitude}
            onChange={(e) => handleFieldChange('longitude', e.target.value)}
            placeholder="e.g., 75.7873"
          />
        </label>
      </div>
    </fieldset>
  )
}

export default LocationFields
