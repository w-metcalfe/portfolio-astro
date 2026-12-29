// Text that rolls when it changes (parts/Roll.astro). Only the part that
// differs moves, and its box eases to the new width so what follows moves with it.

const rolls = new WeakMap<HTMLElement, { text: string; timers: number[] }>();
const widthOf = (el: HTMLElement) => parseFloat(getComputedStyle(el).width) || 0;

const span = (className: string, text: string) => {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
};

export function roll(root: HTMLElement | null, text: string) {
  if (!root) return;
  const mid = root.querySelector<HTMLElement>('.ss-roll__mid')!;
  const last = rolls.get(root) ?? { text: root.textContent, timers: [] };
  if (last.text === text) return;
  last.timers.forEach(clearTimeout);
  const timers: number[] = [];
  rolls.set(root, { text, timers });

  // Off screen, or a still: just the new text
  if (root.closest('.ss-stage:is([data-offscreen], [data-still], [data-instant])')) {
    mid.style.width = '';
    mid.replaceChildren(item(text));
    root.replaceChildren(mid);
    return;
  }

  const [head, tail, numeric] = split(last.text, text);
  const rootWidth = () => {
    const scale = mid.getBoundingClientRect().height / parseFloat(getComputedStyle(mid).height) || 1;
    return root.getBoundingClientRect().width / scale;
  };
  const before = rootWidth();

  const now = text.slice(head, text.length - tail);
  const fade = root.dataset.variant === 'fade';
  const out = item(last.text.slice(head, last.text.length - tail), 'out');
  const live = item('');
  // Digits one at a time, words whole
  const units = fade ? [now] : numeric ? now.split('') : now.split(/(?<=\s)/);
  units.forEach((unit, i) => {
    const char = span('ss-roll__char', unit);
    if (!fade) char.style.animationDelay = `${i * 45}ms`;
    live.append(char);
  });
  mid.replaceChildren(out, live);
  root.replaceChildren(text.slice(0, head), mid, text.slice(text.length - tail));

  // From the old width, to the wider of the two so neither is cut, to the new one
  const next = widthOf(live);
  mid.style.transition = 'none';
  const start = Math.max(0, before - (rootWidth() - widthOf(mid)));
  mid.style.width = `${start}px`;
  void mid.offsetWidth;
  mid.style.transition = '';
  const widest = fade ? next : Math.max(next, start, widthOf(out));
  mid.style.width = `${widest}px`;
  if (widest !== next) timers.push(window.setTimeout(() => (mid.style.width = `${next}px`), 360));
  timers.push(window.setTimeout(() => out.remove(), 700));
}

function item(text: string, kind: 'live' | 'out' = 'live') {
  const el = span('ss-roll__item', text);
  el.toggleAttribute(`data-${kind}`, true);
  return el;
}

/** How much of the start and end is the same in both. A change to words never splits one. */
function split(a: string, b: string): [head: number, tail: number, numeric: boolean] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const numeric = /^[\d.,$€£%+\-−\s]*$/.test(a.slice(head, a.length - tail) + b.slice(head, b.length - tail));
  if (!numeric) {
    const space = (c: string | undefined) => c === undefined || /\s/.test(c);
    while (head > 0 && !space(b[head - 1]) && !space(b[head])) head--;
    while (tail > 0 && !space(b[b.length - tail - 1]) && !space(b[b.length - tail])) tail--;
  }
  return [head, tail, numeric];
}
