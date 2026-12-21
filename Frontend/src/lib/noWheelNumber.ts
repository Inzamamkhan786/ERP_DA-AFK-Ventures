/**
 * Stops the mouse wheel from changing the value of a number box.
 *
 * Browsers step a focused number input up or down when the wheel turns over it, which silently alters
 * quantities and prices while someone is only scrolling the page. Releasing focus on wheel means the wheel
 * scrolls the page as normal and the value is left alone. Runs once for the whole app: every present and
 * future <input type="number"> is covered.
 */
export function disableWheelOnNumberInputs() {
  document.addEventListener(
    'wheel',
    (event) => {
      const el = document.activeElement;
      if (el instanceof HTMLInputElement && el.type === 'number' && el === event.target) el.blur();
    },
    { passive: true },
  );
}
