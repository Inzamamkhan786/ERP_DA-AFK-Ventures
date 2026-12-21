import '../styles/table-feedback.css';

export function TableLoading({ label }: { label: string }) {
  return (
    <div className="card table-loading" role="status">
      <span className="muted">{label}</span>
      <div className="table-loading-rows" aria-hidden="true">
        {Array.from({ length: 3 }, (_, row) => (
          <div className="table-loading-row" key={row}>
            <span /><span /><span />
          </div>
        ))}
      </div>
    </div>
  );
}

export function ReceiptProgress({ received, total }: { received: number; total: number }) {
  const percent = total > 0 ? Math.round(received / total * 100) : 0;
  return (
    <div className="table-quantity-progress">
      <span>{received.toLocaleString('en-IN')} <span className="muted">({percent}%)</span></span>
      {total > 0 && (
        <progress
          className={received >= total ? 'is-complete' : undefined}
          max={total}
          value={received}
          aria-label={`${received} of ${total} units received`}
        />
      )}
    </div>
  );
}
