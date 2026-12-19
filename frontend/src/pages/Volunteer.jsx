
import { useMemo, useState } from 'react'

const initialNeeds = [
  {
    id: 'need-001',
    shelterName: 'Hope Shelter',
    item: 'Blankets',
    quantity: 40,
    allocatedQuantity: 10,
    deliveredQuantity: 5,
    urgency: 'HIGH',
  },
  {
    id: 'need-002',
    shelterName: 'Sunrise Shelter',
    item: 'Winter Jackets',
    quantity: 25,
    allocatedQuantity: 0,
    deliveredQuantity: 0,
    urgency: 'MEDIUM',
  },
  {
    id: 'need-003',
    shelterName: 'Care Home',
    item: 'Food Packets',
    quantity: 60,
    allocatedQuantity: 15,
    deliveredQuantity: 10,
    urgency: 'LOW',
  },
  {
    id: 'need-004',
    shelterName: 'Hope Shelter',
    item: 'Winter Jackets',
    quantity: 20,
    allocatedQuantity: 0,
    deliveredQuantity: 0,
    urgency: 'HIGH',
  },
]

const initialStock = [
  {
    id: 'stock-001',
    collectionPoint: 'Community Centre',
    item: 'Blankets',
    quantity: 50,
    availableQuantity: 35,
  },
  {
    id: 'stock-002',
    collectionPoint: 'North Relief Hub',
    item: 'Winter Jackets',
    quantity: 30,
    availableQuantity: 30,
  },
  {
    id: 'stock-003',
    collectionPoint: 'City Warehouse',
    item: 'Food Packets',
    quantity: 100,
    availableQuantity: 85,
  },
  {
    id: 'stock-004',
    collectionPoint: 'Community Centre',
    item: 'Winter Jackets',
    quantity: 15,
    availableQuantity: 15,
  },
]

const urgencyOrder = { HIGH: 1, MEDIUM: 2, LOW: 3 }

const urgencyColors = {
  HIGH: { background: '#fee2e2', color: '#b91c1c' },
  MEDIUM: { background: '#fef3c7', color: '#92400e' },
  LOW: { background: '#dcfce7', color: '#166534' },
}

const statusColors = {
  CLAIMED: { background: '#dbeafe', color: '#1d4ed8' },
  PICKED_UP: { background: '#fef3c7', color: '#92400e' },
  DELIVERED: { background: '#dcfce7', color: '#166534' },
}

const styles = {
  page: {
    maxWidth: '1100px',
    margin: '0 auto',
    padding: '28px 24px',
    color: '#1f2937',
  },
  card: {
    background: '#fff',
    border: '1px solid #e2e8f0',
    borderRadius: '12px',
    padding: '22px',
    marginBottom: '22px',
    boxShadow: '0 2px 8px rgba(15,23,42,0.04)',
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
    gap: '16px',
  },
  input: {
    width: '100%',
    padding: '11px 12px',
    border: '1px solid #cbd5e1',
    borderRadius: '7px',
    fontSize: '14px',
    boxSizing: 'border-box',
    background: '#fff',
    color: '#1f2937',
  },
  button: {
    background: '#2155d6',
    color: '#fff',
    border: 'none',
    borderRadius: '7px',
    padding: '11px 18px',
    cursor: 'pointer',
    fontWeight: '600',
  },
  secondaryButton: {
    background: '#e8eefc',
    color: '#1d4ed8',
    border: 'none',
    borderRadius: '7px',
    padding: '9px 14px',
    cursor: 'pointer',
    fontWeight: '600',
  },
  badge: {
    display: 'inline-block',
    padding: '5px 10px',
    borderRadius: '20px',
    fontSize: '12px',
    fontWeight: '700',
  },
  muted: {
    color: '#64748b',
    fontSize: '14px',
  },
}

function Volunteer() {
  const [needs, setNeeds] = useState(initialNeeds)
  const [stock, setStock] = useState(initialStock)
  const [claims, setClaims] = useState([])

  const [volunteerName, setVolunteerName] = useState('Alex')
  const [selectedNeedId, setSelectedNeedId] = useState('')
  const [selectedStockId, setSelectedStockId] = useState('')
  const [quantity, setQuantity] = useState('')

  const [message, setMessage] = useState('')
  const [messageType, setMessageType] = useState('success')

  const activeNeeds = useMemo(
    () =>
      needs
        .map((need) => ({
          ...need,
          remainingQuantity: need.quantity - need.allocatedQuantity,
        }))
        .filter((need) => need.remainingQuantity > 0)
        .sort((a, b) => urgencyOrder[a.urgency] - urgencyOrder[b.urgency]),
    [needs]
  )

  const selectedNeed = needs.find(
    (need) => need.id === selectedNeedId
  )

  const matchingStock = stock
    .filter(
      (item) =>
        selectedNeed &&
        item.item === selectedNeed.item &&
        item.availableQuantity > 0
    )
    .sort((a, b) => b.availableQuantity - a.availableQuantity)

  const selectedStock = matchingStock.find(
    (item) => item.id === selectedStockId
  )

  const suggestedQuantity =
    selectedNeed && selectedStock
      ? Math.min(
          selectedNeed.quantity - selectedNeed.allocatedQuantity,
          selectedStock.availableQuantity
        )
      : 0

  const myClaims = claims.filter(
    (claim) =>
      claim.volunteerName.trim().toLowerCase() ===
      volunteerName.trim().toLowerCase()
  )

  function showMessage(text, type = 'success') {
    setMessage(text)
    setMessageType(type)
  }

  function handleNeedChange(id) {
    const need = needs.find((item) => item.id === id)

    if (!need) return

    setSelectedNeedId(id)

    const availableItems = stock
      .filter(
        (item) =>
          item.item === need.item &&
          item.availableQuantity > 0
      )
      .sort((a, b) => b.availableQuantity - a.availableQuantity)

    const firstStock = availableItems[0]

    setSelectedStockId(firstStock ? firstStock.id : '')

    setQuantity(
      firstStock
        ? String(
            Math.min(
              need.quantity - need.allocatedQuantity,
              firstStock.availableQuantity
            )
          )
        : ''
    )

    setMessage('')
  }

  function handleStockChange(id) {
    const item = stock.find((record) => record.id === id)

    setSelectedStockId(item ? id : '')

    if (selectedNeed && item) {
      setQuantity(
        String(
          Math.min(
            selectedNeed.quantity - selectedNeed.allocatedQuantity,
            item.availableQuantity
          )
        )
      )
    } else {
      setQuantity('')
    }
  }

  function handleClaim() {
    setMessage('')

    if (!volunteerName.trim()) {
      showMessage('Please enter your name.', 'error')
      return
    }

    if (!selectedNeed || !selectedStock) {
      showMessage('Please select a need and matching stock.', 'error')
      return
    }

    const claimQuantity = Number(quantity)

    if (
      !Number.isInteger(claimQuantity) ||
      claimQuantity <= 0
    ) {
      showMessage('Enter a valid quantity greater than zero.', 'error')
      return
    }

    if (
      claimQuantity > selectedNeed.quantity - selectedNeed.allocatedQuantity ||
      claimQuantity > selectedStock.availableQuantity
    ) {
      showMessage('Insufficient stock or remaining need quantity.', 'error')
      return
    }

    const newClaim = {
      id: `claim-${Date.now()}`,
      needId: selectedNeed.id,
      stockId: selectedStock.id,
      volunteerName: volunteerName.trim(),
      shelterName: selectedNeed.shelterName,
      collectionPoint: selectedStock.collectionPoint,
      item: selectedNeed.item,
      quantity: claimQuantity,
      status: 'CLAIMED',
    }

    setClaims((previous) => [...previous, newClaim])

    setNeeds((previous) =>
      previous.map((need) =>
        need.id === selectedNeed.id
          ? {
              ...need,
              allocatedQuantity: need.allocatedQuantity + claimQuantity,
            }
          : need
      )
    )

    setStock((previous) =>
      previous.map((item) =>
        item.id === selectedStock.id
          ? {
              ...item,
              availableQuantity: item.availableQuantity - claimQuantity,
            }
          : item
      )
    )

    showMessage(
      `Successfully claimed ${claimQuantity} ${selectedNeed.item}.`
    )

    setQuantity('')
    setSelectedNeedId('')
    setSelectedStockId('')
  }

  function updateClaimStatus(claimId, newStatus) {
    const claim = claims.find((item) => item.id === claimId)

    if (!claim) return

    if (
      (claim.status === 'CLAIMED' && newStatus !== 'PICKED_UP') ||
      (claim.status === 'PICKED_UP' && newStatus !== 'DELIVERED')
    ) {
      showMessage('Invalid status transition.', 'error')
      return
    }

    setClaims((previous) =>
      previous.map((item) =>
        item.id === claimId
          ? { ...item, status: newStatus }
          : item
      )
    )

    if (newStatus === 'DELIVERED') {
      setNeeds((previous) =>
        previous.map((need) =>
          need.id === claim.needId
            ? {
                ...need,
                deliveredQuantity:
                  need.deliveredQuantity + claim.quantity,
              }
            : need
        )
      )
    }

    showMessage(`Claim updated to ${newStatus.replace('_', ' ')}.`)
  }

  return (
    <div style={styles.page}>
      <header style={{ textAlign: 'center', marginBottom: '28px' }}>
        <h1>Volunteer Dashboard</h1>
        <p style={styles.muted}>
          Find available supplies and help fulfil shelter needs.
        </p>
      </header>

      {message && (
        <div
          role="alert"
          style={{
            padding: '13px 16px',
            marginBottom: '20px',
            borderRadius: '8px',
            background: messageType === 'error' ? '#fee2e2' : '#dcfce7',
            color: messageType === 'error' ? '#991b1b' : '#166534',
          }}
        >
          {message}
        </div>
      )}

      <section style={styles.card}>
        <h2>Your Details</h2>
        <label htmlFor="volunteer-name">Volunteer Name</label>
        <input
          id="volunteer-name"
          style={{ ...styles.input, maxWidth: '350px', marginTop: '8px' }}
          value={volunteerName}
          onChange={(event) => setVolunteerName(event.target.value)}
          placeholder="Enter your name"
        />
      </section>

      <section style={styles.card}>
        <h2>Active Shelter Needs</h2>

        <div style={styles.grid}>
          {activeNeeds.map((need) => (
            <div
              key={need.id}
              style={{
                border: selectedNeedId === need.id
                  ? '2px solid #2155d6'
                  : '1px solid #e2e8f0',
                borderRadius: '9px',
                padding: '16px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <strong>{need.shelterName}</strong>
                <span
                  style={{
                    ...styles.badge,
                    ...urgencyColors[need.urgency],
                  }}
                >
                  {need.urgency}
                </span>
              </div>

              <h3>{need.item}</h3>
              <p style={styles.muted}>Requested: {need.quantity}</p>
              <p style={styles.muted}>Allocated: {need.allocatedQuantity}</p>
              <p><strong>Remaining: {need.remainingQuantity}</strong></p>

              <button
                type="button"
                style={styles.secondaryButton}
                onClick={() => handleNeedChange(need.id)}
              >
                {selectedNeedId === need.id ? 'Selected' : 'Select this need'}
              </button>
            </div>
          ))}
        </div>
      </section>

      <section style={styles.card}>
        <h2>Available Matching Supplies</h2>

        {!selectedNeed ? (
          <p style={styles.muted}>Select a shelter need to see matching stock.</p>
        ) : matchingStock.length === 0 ? (
          <p style={styles.muted}>No available stock matches this need.</p>
        ) : (
          <div style={styles.grid}>
            {matchingStock.map((item) => (
              <div
                key={item.id}
                style={{
                  border: selectedStockId === item.id
                    ? '2px solid #2155d6'
                    : '1px solid #e2e8f0',
                  borderRadius: '9px',
                  padding: '16px',
                }}
              >
                <strong>{item.collectionPoint}</strong>
                <h3>{item.item}</h3>
                <p style={styles.muted}>Total: {item.quantity}</p>
                <p><strong>Available: {item.availableQuantity}</strong></p>

                <button
                  type="button"
                  style={styles.secondaryButton}
                  onClick={() => handleStockChange(item.id)}
                >
                  {selectedStockId === item.id ? 'Selected' : 'Select this stock'}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section style={styles.card}>
        <h2>Claim Supplies</h2>

        <div style={styles.grid}>
          <div>
            <label htmlFor="need-select">Shelter Need</label>
            <select
              id="need-select"
              style={{ ...styles.input, marginTop: '8px' }}
              value={selectedNeedId}
              onChange={(event) => handleNeedChange(event.target.value)}
            >
              <option value="">Select a need</option>
              {activeNeeds.map((need) => (
                <option key={need.id} value={need.id}>
                  {need.shelterName} - {need.item}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="stock-select">Collection Point</label>
            <select
              id="stock-select"
              style={{ ...styles.input, marginTop: '8px' }}
              value={selectedStockId}
              onChange={(event) => handleStockChange(event.target.value)}
              disabled={!selectedNeed || matchingStock.length === 0}
            >
              <option value="">Select stock</option>
              {matchingStock.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.collectionPoint} ({item.availableQuantity} available)
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="claim-quantity">Claim Quantity</label>
            <input
              id="claim-quantity"
              type="number"
              min="1"
              max={suggestedQuantity}
              style={{ ...styles.input, marginTop: '8px' }}
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
              disabled={!selectedStock}
            />
            <p style={styles.muted}>
              Suggested quantity: {suggestedQuantity}
            </p>
          </div>
        </div>

        <button
          type="button"
          style={{
            ...styles.button,
            marginTop: '18px',
            opacity: suggestedQuantity > 0 ? 1 : 0.5,
          }}
          onClick={handleClaim}
          disabled={!selectedNeed || !selectedStock || suggestedQuantity <= 0}
        >
          Claim Supplies
        </button>
      </section>

      <section style={styles.card}>
        <h2>My Claims</h2>

        {myClaims.length === 0 ? (
          <p style={styles.muted}>You have not made any claims yet.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: '650px' }}>
              <thead>
                <tr style={{ background: '#f1f5f9', textAlign: 'left' }}>
                  {['Shelter', 'Item', 'Collection Point', 'Quantity', 'Status', 'Action'].map((heading) => (
                    <th key={heading} style={{ padding: '12px' }}>{heading}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {myClaims.map((claim) => (
                  <tr key={claim.id}>
                    <td style={{ padding: '12px', borderTop: '1px solid #e2e8f0' }}>{claim.shelterName}</td>
                    <td style={{ padding: '12px', borderTop: '1px solid #e2e8f0' }}>{claim.item}</td>
                    <td style={{ padding: '12px', borderTop: '1px solid #e2e8f0' }}>{claim.collectionPoint}</td>
                    <td style={{ padding: '12px', borderTop: '1px solid #e2e8f0' }}>{claim.quantity}</td>
                    <td style={{ padding: '12px', borderTop: '1px solid #e2e8f0' }}>
                      <span style={{ ...styles.badge, ...statusColors[claim.status] }}>
                        {claim.status.replace('_', ' ')}
                      </span>
                    </td>
                    <td style={{ padding: '12px', borderTop: '1px solid #e2e8f0' }}>
                      {claim.status === 'CLAIMED' && (
                        <button
                          type="button"
                          style={styles.secondaryButton}
                          onClick={() => updateClaimStatus(claim.id, 'PICKED_UP')}
                        >
                          Mark Picked Up
                        </button>
                      )}
                      {claim.status === 'PICKED_UP' && (
                        <button
                          type="button"
                          style={styles.secondaryButton}
                          onClick={() => updateClaimStatus(claim.id, 'DELIVERED')}
                        >
                          Mark Delivered
                        </button>
                      )}
                      {claim.status === 'DELIVERED' && (
                        <span style={{ color: '#166534', fontWeight: 600 }}>
                          Completed
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <p style={{ ...styles.muted, textAlign: 'center' }}>
        Demo mode: changes reset when you refresh the page.
      </p>
    </div>
  )
}

export default Volunteer
