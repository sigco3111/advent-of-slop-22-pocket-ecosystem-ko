// The start card, the message card for errors, and the shell of the full-page sheets.
import { button, h } from './dom';

export const startCard = (seed: number, notice: string | null, onStart: () => void, onHow: () => void): HTMLElement => {
  const card = h(
    'section',
    'start',
    h('h1', '', 'Pocket ecosystem'),
    h('p', 'start-text', 'Four people live in a sealed dome on Mars. The rescue ship lands in 500 sols. Keep air, food and power in balance until then. The soil breathes too.'),
    h('div', 'start-actions', button('primary', 'Seal the dome', onStart), button('quiet', 'How it works', onHow)),
    h('p', 'start-note', `Dome ${seed}. About two minutes.`, h('span', 'keys', ' Space pauses.')),
  );
  if (notice !== null) card.prepend(h('p', 'notice', notice));
  return card;
};

export const messageCard = (title: string, text: string, detail: string): HTMLElement => {
  const card = h('section', 'message', h('h1', '', title), h('p', '', text), h('p', 'message-detail', detail));
  card.setAttribute('role', 'alert');
  return card;
};

export const sheet = (label: string, onClose: (() => void) | null, ...children: (Node | string)[]): HTMLElement => {
  const body = h('div', 'sheet-body', ...children);
  const el = h('section', 'sheet', body);
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', label);
  el.tabIndex = -1;
  if (onClose !== null) {
    el.prepend(button('sheet-close', 'Close', onClose));
    el.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') onClose();
    });
  }
  return el;
};
