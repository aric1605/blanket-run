
import { useMemo, useState } from 'react'
import { formatLocationLabel } from './location/formatLocation'
import './NeedSearchFilter.css'

const ITEM_TYPES = ['BLANKETS', 'JACKETS', 'FOOD', 'MEDICINE']

const URGENCY_ORDER = {
  HIGH: 1,
  MEDIUM: 2,
  LOW: 3,
}

function getRemainingQuantity(need) {
  return (
    need.remainingQuantity ??
    Math.max(
      0,
      (need.quantity ?? 0) - (need.allocatedQuantity ?? 0)
    )
  )
}

function isNeedClosed(need) {
  return need.isClosed === true || need.status === 'CLOSED'
}

function isNeedFulfilled(need) {
  return (
    need.status === 'FULFILLED' ||
    (Number(need.quantity) > 0 &&
      Number(need.deliveredQuantity || 0) >= Number(need.quantity))
  )
}

function NeedSearchFilter({
  needs = [],
  onSelectNeed,
  selectedNeedId,
}) {
  const [search, setSearch] = useState('')
  const [itemFilter, setItemFilter] = useState('ALL')
  const [urgencyFilter, setUrgencyFilter] = useState('ALL')
  const [openOnly, setOpenOnly] = useState(true)
  const [sortBy, setSortBy] = useState('urgency')

  const filteredNeeds = useMemo(() => {
    const searchTerm = search.trim().toLowerCase()

    let result = needs.filter((need) => {
      const shelterName = (need.shelterName || '').toLowerCase()
      const itemName = (need.item || '').toLowerCase()

      const matchesSearch =
        !searchTerm ||
        shelterName.includes(searchTerm) ||
        itemName.includes(searchTerm)

      const matchesItem =
        itemFilter === 'ALL' || need.item === itemFilter

      const matchesUrgency =
        urgencyFilter === 'ALL' ||
        need.urgency === urgencyFilter

      const remainingQuantity = getRemainingQuantity(need)
      const isClaimable =
        !isNeedClosed(need) && !isNeedFulfilled(need) && remainingQuantity > 0
      const matchesOpen = !openOnly || isClaimable

      return (
        matchesSearch &&
        matchesItem &&
        matchesUrgency &&
        matchesOpen
      )
    })

    result = [...result].sort((a, b) => {
      if (sortBy === 'urgency') {
        return (
          (URGENCY_ORDER[a.urgency] ?? 99) -
          (URGENCY_ORDER[b.urgency] ?? 99)
        )
      }

      if (sortBy === 'remaining-high') {
        return getRemainingQuantity(b) - getRemainingQuantity(a)
      }

      if (sortBy === 'remaining-low') {
        return getRemainingQuantity(a) - getRemainingQuantity(b)
      }

      return 0
    })

    return result
  }, [
    needs,
    search,
    itemFilter,
    urgencyFilter,
    openOnly,
    sortBy,
  ])

  const clearFilters = () => {
    setSearch('')
    setItemFilter('ALL')
    setUrgencyFilter('ALL')
    setOpenOnly(true)
    setSortBy('urgency')
  }

  return (
    <div className="need-search-filter">

      {/* Search and Filters */}
      <div className="need-filter-grid">

        <div className="need-filter-field">
          <label htmlFor="need-search">
            Search shelter or item
          </label>

          <input
            id="need-search"
            type="text"
            placeholder="Search shelter or item..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <div className="need-filter-field">
          <label htmlFor="item-filter">Item Type</label>

          <select
            id="item-filter"
            value={itemFilter}
            onChange={(e) => setItemFilter(e.target.value)}
          >
            <option value="ALL">All Items</option>

            {ITEM_TYPES.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </div>

        <div className="need-filter-field">
          <label htmlFor="urgency-filter">Urgency</label>

          <select
            id="urgency-filter"
            value={urgencyFilter}
            onChange={(e) => setUrgencyFilter(e.target.value)}
          >
            <option value="ALL">All Urgency Levels</option>
            <option value="HIGH">High</option>
            <option value="MEDIUM">Medium</option>
            <option value="LOW">Low</option>
          </select>
        </div>

        <div className="need-filter-field">
          <label htmlFor="sort-filter">Sort By</label>

          <select
            id="sort-filter"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
          >
            <option value="urgency">
              Urgency (High to Low)
            </option>

            <option value="remaining-high">
              Remaining Quantity (High to Low)
            </option>

            <option value="remaining-low">
              Remaining Quantity (Low to High)
            </option>
          </select>
        </div>
      </div>

      {/* Open Needs Toggle and Clear Filters */}
      <div className="need-filter-actions">

        <label className="open-needs-toggle">
          <input
            type="checkbox"
            checked={openOnly}
            onChange={(e) => setOpenOnly(e.target.checked)}
          />

          Open needs only
        </label>

        <button
          type="button"
          className="clear-filters-button"
          onClick={clearFilters}
        >
          Clear Filters
        </button>
      </div>

      {/* Results Count */}
      <p className="need-results-count">
        Showing {filteredNeeds.length} of {needs.length} needs
      </p>

      {/* Filtered Need Cards */}
      {filteredNeeds.length === 0 ? (

        <div className="need-empty-state">
          <h3>No matching needs found</h3>

          <p>
            Try changing your search or clearing the filters.
          </p>

          <button type="button" onClick={clearFilters}>
            Reset Filters
          </button>
        </div>

      ) : (

        <div className="need-filtered-grid">

          {filteredNeeds.map((need) => {
            const remainingQuantity = getRemainingQuantity(need)
            const closed = isNeedClosed(need)
            const fulfilled = isNeedFulfilled(need)
            const isFullyAllocated = !closed && !fulfilled && remainingQuantity <= 0
            const isDisabled = closed || fulfilled || isFullyAllocated
            const isSelected = selectedNeedId === need.id
            const locationText = formatLocationLabel(need.location)

            return (
              <div
                key={need.id}
                className={`filtered-need-card ${
                  isSelected ? 'selected' : ''
                }`}
              >

                <div className="filtered-need-heading">
                  <strong>{need.shelterName}</strong>

                  <span
                    className={`urgency-badge ${
                      (need.urgency || '').toLowerCase()
                    }`}
                  >
                    {closed ? 'CLOSED' : fulfilled ? 'FULFILLED' : need.urgency}
                  </span>
                </div>

                <h3>{need.item}</h3>

                {locationText && (
                  <p>Location: {locationText}</p>
                )}

                <p>
                  Requested: {need.quantity}
                </p>

                <p>
                  Allocated: {need.allocatedQuantity ?? 0}
                </p>

                <p className="remaining-quantity">
                  {closed
                    ? `Unallocated: ${remainingQuantity}`
                    : `Remaining: ${remainingQuantity}`}
                </p>

                <button
                  type="button"
                  disabled={isDisabled}
                  onClick={() => onSelectNeed(need.id)}
                >
                  {closed
                    ? 'Closed to new claims'
                    : fulfilled
                      ? 'Fulfilled'
                      : isFullyAllocated
                        ? 'Fully allocated'
                        : isSelected
                          ? 'Selected'
                          : 'Select this need'}
                </button>

              </div>
            )
          })}

        </div>
      )}

    </div>
  )
}

export default NeedSearchFilter
