import { useId } from 'react';

/**
 * A small "i" that explains a number. The note shows on hover, and on keyboard focus or a tap (phones have no hover).
 * `align="right"` opens it leftwards, for icons near the right edge of the screen.
 */
export function InfoTip({ text, label, align }: { text: string; label: string; align?: 'right' }) {
  const id = useId();
  return (
    <span className={align === 'right' ? 'info-tip right' : 'info-tip'}>
      <button type="button" className="info-tip-icon" aria-label={`What is ${label}?`} aria-describedby={id}>
        i
      </button>
      <span role="tooltip" id={id} className="info-tip-text">
        {text}
      </span>
    </span>
  );
}
