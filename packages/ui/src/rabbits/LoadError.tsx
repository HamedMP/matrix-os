/** A load failure always offers its fix (quality bar §10): the message and one "Try again" that reads again. */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="matrix-rabbits-error" role="alert">
      <p>{message}</p>
      <button type="button" className="matrix-rabbit-back" onClick={onRetry}>Try again</button>
    </div>
  );
}
