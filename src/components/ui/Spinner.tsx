// A small spinning circle with a text label. The label is what screen readers announce.
export function Spinner({ label, className = "" }: { label: string; className?: string }) {
  return (
    <p className={`spinner-row ${className}`} role="status">
      <span className="spinner" aria-hidden="true" />
      <span>{label}</span>
    </p>
  );
}
