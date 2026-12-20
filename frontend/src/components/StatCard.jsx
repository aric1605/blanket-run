import './StatCard.css'

function StatCard({
  title,
  value,
  description,
  loading = false,
  error = false,
}) {
  return (
    <article className={`stat-card${error ? ' stat-card-error' : ''}`}>
      <p className="stat-card-title">{title}</p>

      {loading ? (
        <div className="stat-card-value stat-card-loading">
          Loading...
        </div>
      ) : error ? (
        <div className="stat-card-value">—</div>
      ) : (
        <div className="stat-card-value">
          {Number(value ?? 0).toLocaleString('en-IN')}
        </div>
      )}

      {description && (
        <p className="stat-card-description">{description}</p>
      )}
    </article>
  )
}

export default StatCard
