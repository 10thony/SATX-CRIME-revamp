type BulletinSpinnerProps = {
  /** Shown below the block animation (uppercase via CSS). */
  label?: string
  /** Smaller blocks and padding for inline or footer use. */
  compact?: boolean
}

export function BulletinSpinner({ label = 'Loading', compact = false }: BulletinSpinnerProps) {
  return (
    <div
      className={`bulletin-spinner${compact ? ' bulletin-spinner--compact' : ''}`}
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <div className="bulletin-spinner__blocks" aria-hidden="true">
        <span />
        <span />
        <span />
        <span />
      </div>
      {label ? <span className="bulletin-spinner__label">{label}</span> : null}
    </div>
  )
}
