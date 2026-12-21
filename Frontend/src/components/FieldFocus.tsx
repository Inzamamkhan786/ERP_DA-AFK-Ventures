import { useEffect } from 'react';

const FIELD = 'input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=hidden]), select, textarea';

/**
 * Phones: when a field is tapped the on-screen keyboard covers half the page. This scrolls the tapped field
 * to the middle of what is still visible, so the neighbouring fields stay on screen, and keeps it there while the keyboard opens.
 */
export function FieldFocus() {
  useEffect(() => {
    const phone = window.matchMedia('(max-width: 760px)');
    const viewport = window.visualViewport;
    let timer: number | undefined;

    const center = () => {
      const el = document.activeElement;
      if (!phone.matches || !(el instanceof HTMLElement) || !el.matches(FIELD)) return;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    };
    // wait for the keyboard animation before scrolling
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(center, 300);
    };

    // the keyboard shrinks the visible area: give pages room below so the field can really reach the middle
    const sync = () => {
      const open = phone.matches && !!viewport && viewport.height < window.innerHeight - 120;
      document.documentElement.classList.toggle('keyboard-open', open);
      if (open) later();
    };

    document.addEventListener('focusin', later);
    viewport?.addEventListener('resize', sync);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('focusin', later);
      viewport?.removeEventListener('resize', sync);
      document.documentElement.classList.remove('keyboard-open');
    };
  }, []);

  return null;
}
