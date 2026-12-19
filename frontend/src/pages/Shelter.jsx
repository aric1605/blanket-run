
import { useState } from 'react'

function Shelter() {
  const [needs, setNeeds] = useState([
    {
      id: 1,
      item: 'BLANKETS',
      quantity: 100,
      allocatedQuantity: 40,
      deliveredQuantity: 20,
      urgency: 'HIGH',
    },
    {
      id: 2,
      item: 'JACKETS',
      quantity: 50,
      allocatedQuantity: 0,
      deliveredQuantity: 0,
      urgency: 'MEDIUM',
    },
  ])

  const [item, setItem] = useState('BLANKETS')
  const [quantity, setQuantity] = useState('')
  const [urgency, setUrgency] = useState('MEDIUM')

  // Edit requirement states
  const [editingId, setEditingId] = useState(null)
  const [editQuantity, setEditQuantity] = useState('')
  const [editUrgency, setEditUrgency] = useState('MEDIUM')

  // Add a new requirement
  function addNeed(e) {
    e.preventDefault()

    if (
      !quantity ||
      !Number.isInteger(Number(quantity)) ||
      Number(quantity) <= 0
    ) {
      alert('Please enter a valid positive whole number.')
      return
    }

    const newNeed = {
      id: Date.now(),
      item,
      quantity: Number(quantity),
      allocatedQuantity: 0,
      deliveredQuantity: 0,
      urgency,
    }

    setNeeds((previousNeeds) => [...previousNeeds, newNeed])
    setQuantity('')
  }

  // Start editing
  function startEditing(need) {
    setEditingId(need.id)
    setEditQuantity(String(need.quantity))
    setEditUrgency(need.urgency)
  }

  // Save edited requirement
  function saveEdit(id) {
    const newQuantity = Number(editQuantity)

    if (
      !editQuantity ||
      !Number.isInteger(newQuantity) ||
      newQuantity <= 0
    ) {
      alert('Please enter a valid positive whole number.')
      return
    }

    const needToEdit = needs.find((need) => need.id === id)

    if (newQuantity < needToEdit.allocatedQuantity) {
      alert(
        `Quantity cannot be less than the already reserved quantity (${needToEdit.allocatedQuantity}).`
      )
      return
    }

    setNeeds((previousNeeds) =>
      previousNeeds.map((need) =>
        need.id === id
          ? {
              ...need,
              quantity: newQuantity,
              urgency: editUrgency,
            }
          : need
      )
    )

    setEditingId(null)
    setEditQuantity('')
  }

  // Cancel editing
  function cancelEdit() {
    setEditingId(null)
    setEditQuantity('')
  }

  // Derive requirement status
  function getStatus(need) {
    if (need.deliveredQuantity === need.quantity) {
      return 'FULFILLED'
    }

    if (need.allocatedQuantity === need.quantity) {
      return 'FULLY RESERVED'
    }

    if (need.allocatedQuantity > 0) {
      return 'PARTIALLY RESERVED'
    }

    return 'OPEN'
  }

  // Dashboard statistics
  const totalRequested = needs.reduce(
    (sum, need) => sum + need.quantity,
    0
  )

  const totalReserved = needs.reduce(
    (sum, need) => sum + need.allocatedQuantity,
    0
  )

  const totalDelivered = needs.reduce(
    (sum, need) => sum + need.deliveredQuantity,
    0
  )

  const activeNeeds = needs.filter(
    (need) => need.deliveredQuantity < need.quantity
  ).length

  return (
    <div className="shelter-page">
      <h1>Shelter Dashboard</h1>
      <p>Manage your shelter's supply requirements.</p>

      {/* Summary cards */}
      <div className="shelter-stats">
        <div className="shelter-stat">
          <h3>Total Requested</h3>
          <h2>{totalRequested}</h2>
        </div>

        <div className="shelter-stat">
          <h3>Total Reserved</h3>
          <h2>{totalReserved}</h2>
        </div>

        <div className="shelter-stat">
          <h3>Total Delivered</h3>
          <h2>{totalDelivered}</h2>
        </div>

        <div className="shelter-stat">
          <h3>Active Needs</h3>
          <h2>{activeNeeds}</h2>
        </div>
      </div>

      {/* Create requirement form */}
      <div className="shelter-panel">
        <h2>Create Supply Requirement</h2>

        <form onSubmit={addNeed} className="need-form">
          <label>
            Item

            <select
              value={item}
              onChange={(e) => setItem(e.target.value)}
            >
              <option value="BLANKETS">Blankets</option>
              <option value="JACKETS">Jackets</option>
              <option value="FOOD">Food</option>
              <option value="MEDICINE">Medicine</option>
            </select>
          </label>

          <label>
            Quantity

            <input
              type="number"
              min="1"
              step="1"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              placeholder="Enter quantity"
              required
            />
          </label>

          <label>
            Urgency

            <select
              value={urgency}
              onChange={(e) => setUrgency(e.target.value)}
            >
              <option value="HIGH">High</option>
              <option value="MEDIUM">Medium</option>
              <option value="LOW">Low</option>
            </select>
          </label>

          <button type="submit">Add Requirement</button>
        </form>
      </div>

      {/* Requirements list */}
      <div className="shelter-panel">
        <h2>Your Requirements</h2>

        {needs.map((need) => (
          <div className="need-card" key={need.id}>
            <div className="need-heading">
              <h3>{need.item}</h3>
              <span>{getStatus(need)}</span>
            </div>

            {editingId === need.id ? (
              /* Edit requirement form */
              <div className="edit-need-form">
                <label>
                  Quantity

                  <input
                    type="number"
                    min={Math.max(1, need.allocatedQuantity)}
                    step="1"
                    value={editQuantity}
                    onChange={(e) =>
                      setEditQuantity(e.target.value)
                    }
                  />
                </label>

                <label>
                  Urgency

                  <select
                    value={editUrgency}
                    onChange={(e) =>
                      setEditUrgency(e.target.value)
                    }
                  >
                    <option value="HIGH">High</option>
                    <option value="MEDIUM">Medium</option>
                    <option value="LOW">Low</option>
                  </select>
                </label>

                <div className="edit-need-actions">
                  <button
                    type="button"
                    onClick={() => saveEdit(need.id)}
                  >
                    Save Changes
                  </button>

                  <button
                    type="button"
                    onClick={cancelEdit}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <>
                <p>Requested: {need.quantity}</p>
                <p>Reserved: {need.allocatedQuantity}</p>
                <p>Delivered: {need.deliveredQuantity}</p>
                <p>Urgency: {need.urgency}</p>

                <button
                  type="button"
                  onClick={() => startEditing(need)}
                >
                  Edit Requirement
                </button>

                {/* Reserved progress */}
                <div className="progress-section">
                  <div className="progress-label">
                    <span>Reserved Progress</span>

                    <span>
                      {Math.round(
                        (need.allocatedQuantity / need.quantity) * 100
                      )}%
                    </span>
                  </div>

                  <div className="progress-track">
                    <div
                      className="progress-fill reserved-fill"
                      style={{
                        width: `${(need.allocatedQuantity / need.quantity) * 100}%`,
                      }}
                    />
                  </div>
                </div>

                {/* Delivered progress */}
                <div className="progress-section">
                  <div className="progress-label">
                    <span>Delivered Progress</span>

                    <span>
                      {Math.round(
                        (need.deliveredQuantity / need.quantity) * 100
                      )}%
                    </span>
                  </div>

                  <div className="progress-track">
                    <div
                      className="progress-fill delivered-fill"
                      style={{
                        width: `${(need.deliveredQuantity / need.quantity) * 100}%`,
                      }}
                    />
                  </div>
                </div>

                <p>
                  Remaining to reserve:{' '}
                  {need.quantity - need.allocatedQuantity}
                </p>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

export default Shelter
