// The start card, the message card for errors, and the shell of the full-page sheets.
import { button, h } from './dom';

export const startCard = (seed: number, notice: string | null, onStart: () => void, onHow: () => void): HTMLElement => {
  const card = h(
    'section',
    'start',
    h('h1', '', '포켓 생태계'),
    h('p', 'start-text', '화성의 밀폐 돔에 대원 네 명이 살고 있습니다. 구조선은 500솔 뒤에 도착합니다. 그때까지 공기, 식량, 전력의 균형을 지키세요. 토양도 숨을 쉽니다.'),
    h('div', 'start-actions', button('primary', '돔 밀폐하기', onStart), button('quiet', '작동 원리', onHow)),
    h('p', 'start-note', `돔 ${seed} · 약 2분`, h('span', 'keys', ' Space로 일시정지합니다.')),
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
    el.prepend(button('sheet-close', '닫기', onClose));
    el.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') onClose();
    });
  }
  return el;
};
