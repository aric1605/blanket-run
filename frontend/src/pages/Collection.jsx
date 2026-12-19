
import { useState } from 'react'

function Collection() {
  const [stocks, setStocks] = useState([
    {
      id: 1,
      collectionPoint: 'Jaipur Collection Centre',
      item: 'BLANKETS',
      quantity: 200,
      availableQuantity: 150,
    },
    {
      id: 2,
      collectionPoint: 'LNMIIT Collection Centre',
      item: 'JACKETS',
      quantity: 100,
      availableQuantity: 100,
    },
  ])

  const [collectionPoint, setCollectionPoint] = useState('')
  const [item, setItem] = useState('BLANKETS')
  const [quantity, setQuantity] = useState('')

  // Edit stock states
  const [editingId, setEditingId] = useState(null)
  const [editQuantity, setEditQuantity] = useState('')

  // Add new stock
  function addStock(e) {
    e.preventDefault()

    if (
      !collectionPoint.trim() ||
      !quantity ||
      !Number.isInteger(Number(quantity)) ||
      Number(quantity) <= 0
    ) {
      alert('Please enter valid stock details.')
      return
    }

    const newStock = {
      id: Date.now(),
      collectionPoint: collectionPoint.trim(),
      item,
      quantity: Number(quantity),
      availableQuantity: Number(quantity),
    }

    setStocks((previousStocks) => [
      ...previousStocks,
      newStock,
    ])

    setCollectionPoint('')
    setQuantity('')
  }

  // Start editing stock
  function startEditing(stock) {
    setEditingId(stock.id)
    setEditQuantity(String(stock.quantity))
  }

  // Save stock changes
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

    const stockToEdit = stocks.find(
      (stock) => stock.id === id
    )

    const reservedQuantity =
      stockToEdit.quantity - stockToEdit.availableQuantity

    if (newQuantity < reservedQuantity) {
      alert(
        `Total stock cannot be less than reserved stock (${reservedQuantity}).`
      )
      return
    }

    const newAvailableQuantity =
      newQuantity - reservedQuantity

    setStocks((previousStocks) =>
      previousStocks.map((stock) =>
        stock.id === id
          ? {
              ...stock,
              quantity: newQuantity,
              availableQuantity: newAvailableQuantity,
            }
          : stock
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

  // Calculate total stock
  const totalStock = stocks.reduce(
    (sum, stock) => sum + stock.quantity,
    0
  )

  // Calculate available stock
  const availableStock = stocks.reduce(
    (sum, stock) => sum + stock.availableQuantity,
    0
  )

  return (
    <div className="shelter-page">
      <h1>Collection Point Dashboard</h1>
      <p>Manage your collection point's available supplies.</p>

      {/* Summary cards */}
      <div className="shelter-stats">
        <div className="shelter-stat">
          <h3>Total Stock</h3>
          <h2>{totalStock}</h2>
        </div>

        <div className="shelter-stat">
          <h3>Available Stock</h3>
          <h2>{availableStock}</h2>
        </div>
      </div>

      {/* Add stock form */}
      <div className="shelter-panel">
        <h2>Add Available Stock</h2>

        <form onSubmit={addStock} className="need-form">
          <label>
            Collection Point

            <input
              type="text"
              value={collectionPoint}
              onChange={(e) =>
                setCollectionPoint(e.target.value)
              }
              placeholder="Enter collection point"
              required
            />
          </label>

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

          <button type="submit">Add Stock</button>
        </form>
      </div>

      {/* Stock records */}
      <div className="shelter-panel">
        <h2>Available Stock Records</h2>

        {stocks.length === 0 ? (
          <p>No stock records available.</p>
        ) : (
          stocks.map((stock) => {
            const reservedQuantity =
              stock.quantity - stock.availableQuantity

            return (
              <div className="need-card" key={stock.id}>
                <div className="need-heading">
                  <h3>{stock.item}</h3>

                  <span>
                    {stock.availableQuantity > 0
                      ? 'AVAILABLE'
                      : 'OUT OF STOCK'}
                  </span>
                </div>

                <p>
                  Collection Point: {stock.collectionPoint}
                </p>

                {editingId === stock.id ? (
                  <div className="edit-need-form">
                    <label>
                      Total Quantity

                      <input
                        type="number"
                        min={Math.max(1, reservedQuantity)}
                        step="1"
                        value={editQuantity}
                        onChange={(e) =>
                          setEditQuantity(e.target.value)
                        }
                      />
                    </label>

                    <div className="edit-need-actions">
                      <button
                        type="button"
                        onClick={() => saveEdit(stock.id)}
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
                    <p>Total Stock: {stock.quantity}</p>

                    <p>
                      Available Stock: {stock.availableQuantity}
                    </p>

                    <p>
                      Reserved Stock: {reservedQuantity}
                    </p>

                    <button
                      type="button"
                      onClick={() => startEditing(stock)}
                    >
                      Edit Stock
                    </button>
                  </>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

export default Collection
