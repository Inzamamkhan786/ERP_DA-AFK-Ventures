import { useEffect } from 'react';

/**
 * Phones show `table.cards` tables as stacked cards, each cell labelled by its column.
 * This copies every header's text onto the cells below it (as data-label) and keeps doing so as pages re-render.
 */
export function ResponsiveTables() {
  useEffect(() => {
    const label = () => {
      document.querySelectorAll<HTMLTableElement>('table.cards').forEach((table) => {
        const heads = [...table.querySelectorAll(':scope > thead > tr > th')].map((th) => th.textContent?.trim() ?? '');
        table.querySelectorAll(':scope > tbody > tr').forEach((row) => {
          [...row.children].forEach((cell, i) => {
            if (cell instanceof HTMLElement && cell.tagName === 'TD' && cell.dataset.label !== (heads[i] ?? '')) cell.dataset.label = heads[i] ?? '';
          });
        });
      });
    };
    label();
    const observer = new MutationObserver(label);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  return null;
}
