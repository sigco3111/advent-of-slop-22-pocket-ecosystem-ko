// Small DOM helpers. Every setter remembers what it last wrote, so the page is touched only when a value changes.

export const h = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = '',
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  if (cls !== '') el.className = cls;
  el.append(...children);
  return el;
};

export const button = (cls: string, text: string, onClick: () => void): HTMLButtonElement => {
  const el = h('button', cls, text);
  el.type = 'button';
  el.addEventListener('click', (event) => {
    onClick();
    // After a mouse or touch press, give the keyboard back to the page so that Space pauses. Keyboard focus stays.
    if (event.detail > 0) el.blur();
  });
  return el;
};

const last = new WeakMap<Element, Map<string, string | null>>();
const changed = (el: Element, key: string, value: string | null): boolean => {
  let seen = last.get(el);
  if (seen === undefined) last.set(el, (seen = new Map()));
  if (seen.has(key) && seen.get(key) === value) return false;
  seen.set(key, value);
  return true;
};

export const setText = (el: Element, value: string): void => {
  if (changed(el, '#text', value)) el.textContent = value;
};

export const setAttr = (el: Element, name: string, value: string | null): void => {
  if (!changed(el, name, value)) return;
  if (value === null) el.removeAttribute(name);
  else el.setAttribute(name, value);
};

export const setStyle = (el: HTMLElement | SVGElement, name: string, value: string): void => {
  if (changed(el, `style:${name}`, value)) el.style.setProperty(name, value);
};

export const svg = <K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
  ...children: (Node | string)[]
): SVGElementTagNameMap[K] => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
  el.append(...children);
  return el;
};

export const number = (value: number, digits = 0): string => {
  if (!Number.isFinite(value)) throw new Error(`Cannot show a number that is not finite: ${value}`);
  const rounded = Number(value.toFixed(digits));
  const text = Math.abs(rounded).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return rounded < 0 ? `\u2212${text}` : text;
};

export const signed = (value: number, digits = 0): string => {
  const text = number(value, digits);
  return Number(value.toFixed(digits)) > 0 ? `+${text}` : text;
};

export const link = (text: string, href: string): HTMLAnchorElement => {
  const a = h('a', '', text);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
};
