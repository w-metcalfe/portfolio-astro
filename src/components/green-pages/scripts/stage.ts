// Runs a scene: plays its script in a loop while it is on screen, moves the
// drawn cursor, and hands every state change to the scene's own `bind`, which
// writes it to the DOM. CSS does the actual animating.
//
// Positions are in stage pixels: the scene's design size, before it is scaled
// to fit its column.

import { PAUSE } from './pause';

export type Point = { x: number; y: number };
/** An element's data-target name (aims at its middle), a point inside it as fractions of its box, or a stage position */
export type Target = string | Point | { at: string; x?: number; y?: number };

export interface Act<S> {
  /** Change the scene's state. Resolves once it has painted. */
  set(patch: Partial<S>): Promise<void>;
  /** The same, with transitions off */
  snap(patch: Partial<S>): Promise<void>;
  wait(ms: number): Promise<void>;
  move(to: Target, opts?: { duration?: number }): Promise<void>;
  /** Move there and press */
  click(to: Target): Promise<void>;
  /** Scroll a screen to `top`, in px */
  scroll(name: string, top: number, duration: number): Promise<void>;
  rect(name: string): Point & { width: number; height: number };
}

export interface Scene<S> {
  /** State at the start of each loop. The .astro markup has to match it. */
  initial: S;
  /** The still shown to people who ask for reduced motion */
  poster: S;
  script(a: Act<S>): Promise<void>;
  /** Finds the scene's elements once and returns the function that draws a state */
  bind(stage: HTMLElement): (state: S, before: S) => void;
  /** ms the cursor may rest, after acting, before it fades out. false keeps it on screen. */
  idle?: number | false;
}

/** Thrown inside a script when its run is over */
class Stopped extends Error {}

/** How long a cursor that hasn't moved yet stays in shot at the start of a loop */
const LEAD = 1200;
const FACES = ['600 16px "Figtree GP"', '400 16px "Source Serif GP"', '400 17px "Source Serif GX"', '600 12px "Roboto GX"'];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** Sets or removes `data-<name>`, which is what the CSS reads */
export const flag = (el: Element | null, name: string, on: boolean) => {
  el?.toggleAttribute(`data-${name}`, on);
};

/** Registers a scene as a custom element, so it starts and stops with its markup on any page or navigation */
export function defineScene<S extends object>(tag: string, scene: Scene<S>) {
  if (customElements.get(tag)) return;
  customElements.define(
    tag,
    class extends HTMLElement {
      #life?: AbortController;
      connectedCallback() {
        this.#life = new AbortController();
        mount(this, scene, this.#life.signal);
      }
      disconnectedCallback() {
        this.#life?.abort();
      }
    },
  );
}

function mount<S extends object>(host: HTMLElement, scene: Scene<S>, life: AbortSignal) {
  const stage = host.querySelector<HTMLElement>('.ss-stage')!;
  const cursor = stage.querySelector<HTMLElement>('.ss-cursor')!;
  const home: Point = { x: Number(cursor.dataset.x), y: Number(cursor.dataset.y) };
  const draw = scene.bind(stage);
  const idle = scene.idle ?? 4000;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');

  let state = { ...scene.initial };
  let pos = home;
  let hovered: Element | null = null;
  let run: AbortController | null = null;
  let onScreen = false;
  /** Has been on screen, or drawn as a still */
  let drawn = false;

  // Held by the reader. Steps wait in `gate`, and time spent held doesn't count towards a movement.
  let paused = false;
  let held = 0;
  let release: (() => void)[] = [];

  // The cursor steps out of the shot when it has nothing to do
  let lastActive = 0;
  let loopStart = 0;
  let loopHeld = 0;
  let moved = false;
  /** How long into the loop the cursor first moves, learned from the first run */
  let firstMove: number | null = null;
  let idleTimer = 0;
  let revealTimer = 0;

  const put = (patch: Partial<S>) => {
    const before = state;
    state = { ...state, ...patch };
    draw(state, before);
  };

  const place = (p: Point) => {
    if (loopStart && !moved && Math.hypot(p.x - pos.x, p.y - pos.y) > 0.5) {
      moved = true;
      firstMove ??= performance.now() - loopStart - (held - loopHeld);
    }
    pos = p;
    lastActive = performance.now();
    cursor.style.transform = `translate(${p.x}px, ${p.y}px)`;
    flag(cursor, 'idle', false);
  };

  const find = (name: string) => {
    const el = stage.querySelector<HTMLElement>(`[data-target="${name}"]`);
    if (!el) throw new Error(`No element with data-target="${name}"`);
    return el;
  };
  const elementOf = (t: Target) => (typeof t === 'string' ? find(t) : 'at' in t ? find(t.at) : null);

  const rectOf = (el: HTMLElement) => {
    const s = stage.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    const scale = s.width / stage.offsetWidth || 1;
    return { x: (b.left - s.left) / scale, y: (b.top - s.top) / scale, width: b.width / scale, height: b.height / scale };
  };

  const resolve = (t: Target): Point => {
    if (typeof t === 'object' && !('at' in t)) return t;
    const r = rectOf(elementOf(t)!);
    const { x = 0.5, y = 0.5 } = typeof t === 'object' ? t : {};
    return { x: r.x + r.width * x, y: r.y + r.height * y };
  };

  // A row stays hovered while the cursor is on a button inside it, as in a browser
  const chain = (el: Element | null) => {
    const out: Element[] = [];
    for (let n = el; n && n !== stage; n = n.parentElement) if (n.hasAttribute('data-target')) out.push(n);
    return out;
  };
  const hover = (el: Element | null) => {
    if (hovered === el) return;
    const next = chain(el);
    chain(hovered).forEach((n) => next.includes(n) || flag(n, 'hover', false));
    next.forEach((n) => flag(n, 'hover', true));
    hovered = el;
  };

  /** The script API for one run. Every step rejects with Stopped once the run is over. */
  const createAct = (signal: AbortSignal): Act<S> => {
    const pause = <T>(schedule: (done: () => void) => T, cancel: (id: T) => void) =>
      new Promise<void>((res, rej) => {
        if (signal.aborted) return rej(new Stopped());
        const stop = () => {
          cancel(id);
          rej(new Stopped());
        };
        const id = schedule(() => {
          signal.removeEventListener('abort', stop);
          res();
        });
        signal.addEventListener('abort', stop, { once: true });
      });
    const gate = async () => {
      if (!paused) return;
      const from = performance.now();
      await pause(
        (done) => {
          release.push(done);
          return done;
        },
        (done) => (release = release.filter((d) => d !== done)),
      );
      held += performance.now() - from;
    };
    const frame = async () => {
      await pause((done) => requestAnimationFrame(done), cancelAnimationFrame);
      await gate();
    };
    const wait = async (ms: number) => {
      await pause((done) => window.setTimeout(done, ms), clearTimeout);
      await gate();
    };
    const painted = async () => {
      await frame();
      await frame();
    };
    const tween = async (ms: number, step: (t: number) => void) => {
      const start = performance.now();
      const heldBefore = held;
      for (;;) {
        const t = Math.min(1, (performance.now() - start - (held - heldBefore)) / ms);
        step(t);
        if (t === 1) return;
        await frame();
      }
    };

    const move: Act<S>['move'] = async (to, opts) => {
      const from = pos;
      const end = resolve(to);
      const target = elementOf(to);
      const dist = Math.hypot(end.x - from.x, end.y - from.y);
      if (dist < 0.5) return hover(target);
      // Leave hover only on what the cursor actually leaves
      const next = chain(target);
      hover(chain(hovered).find((n) => next.includes(n)) ?? null);
      // A hand travels in a shallow arc, quicker over short hops
      const bow = Math.min(dist * 0.08, 24);
      const nx = -(end.y - from.y) / dist;
      const ny = (end.x - from.x) / dist;
      await tween(opts?.duration ?? clamp(260 + dist * 0.9, 300, 650), (t) => {
        const e = easeInOutCubic(t);
        const lift = Math.sin(Math.PI * e) * bow;
        place({ x: from.x + (end.x - from.x) * e + nx * lift, y: from.y + (end.y - from.y) * e + ny * lift });
      });
      hover(target);
    };

    return {
      wait,
      move,
      rect: (name) => rectOf(find(name)),
      async set(patch) {
        put(patch);
        await painted();
      },
      async snap(patch) {
        flag(stage, 'instant', true);
        put(patch);
        // Lands while transitions are off, even if no frame is drawn before they are back
        void stage.offsetWidth;
        try {
          await painted();
        } finally {
          flag(stage, 'instant', false);
        }
      },
      async click(to) {
        await move(to);
        await wait(120);
        const pressed = [cursor, elementOf(to)];
        pressed.forEach((el) => flag(el, 'pressed', true));
        try {
          await wait(100);
        } finally {
          pressed.forEach((el) => flag(el, 'pressed', false));
        }
      },
      async scroll(name, top, duration) {
        const el = find(name);
        const from = el.scrollTop;
        const end = clamp(top, 0, el.scrollHeight - el.clientHeight);
        // You can only scroll what the pointer is over
        const box = rectOf(el);
        const inside = pos.x >= box.x + 8 && pos.x <= box.x + box.width - 8 && pos.y >= box.y + 8 && pos.y <= box.y + box.height - 8;
        if (!inside) {
          await move({ x: box.x + box.width * 0.6, y: box.y + box.height * 0.55 });
          await wait(120);
        }
        flag(el.parentElement, 'scrolling', true);
        try {
          await tween(duration, (t) => {
            el.scrollTop = from + (end - from) * easeInOutCubic(t);
            placeThumb(el);
          });
        } finally {
          flag(el.parentElement, 'scrolling', false);
        }
      },
    };
  };

  const watchIdle = () => {
    if (idle === false) return;
    lastActive = performance.now();
    idleTimer = window.setInterval(() => {
      const now = performance.now();
      if (paused) lastActive = now;
      else if (!moved) {
        // Later loops know when the cursor moves; beginLoop handles those
        if (firstMove === null && now - lastActive > LEAD) flag(cursor, 'idle', true);
      } else if (stage.querySelector('[data-hover]') || cursor.hasAttribute('data-pressed')) lastActive = now;
      else if (now - lastActive > idle) flag(cursor, 'idle', true);
    }, 150);
  };
  const beginLoop = () => {
    loopStart = performance.now();
    loopHeld = held;
    moved = false;
    window.clearTimeout(revealTimer);
    if (idle === false || firstMove === null || firstMove <= LEAD) return;
    // A long opening wait: out now, back in just before the first move
    flag(cursor, 'idle', true);
    revealTimer = window.setTimeout(() => flag(cursor, 'idle', false), firstMove - 400);
  };

  /** Back to the first frame, or the still. Nobody sees it, so nothing transitions. */
  const reset = () => {
    window.clearInterval(idleTimer);
    window.clearTimeout(revealTimer);
    loopStart = 0;
    hover(null);
    stage.querySelectorAll<HTMLElement>('.ss-scroll').forEach((el) => {
      el.scrollTop = 0;
      placeThumb(el);
    });
    put(reduced.matches ? scene.poster : scene.initial);
    place(home);
  };

  const start = async () => {
    if (run || !onScreen || document.hidden || reduced.matches) return;
    const mine = (run = new AbortController());
    // Text is measured as it moves, so the faces have to be in first
    await Promise.all(FACES.map((f) => document.fonts.load(f))).catch(() => {});
    if (mine.signal.aborted) return;
    flag(stage, 'offscreen', false);
    const act = createAct(mine.signal);
    watchIdle();
    try {
      for (;;) {
        beginLoop();
        await scene.script(act);
      }
    } catch (e) {
      if (e instanceof Stopped) return;
      console.error('[green-pages]', e);
      stop();
    }
  };
  const stop = () => {
    run?.abort();
    run = null;
    flag(stage, 'offscreen', true);
    reset();
  };

  const update = () => {
    flag(stage, 'still', reduced.matches);
    // Not reached yet: the markup is already the first frame, and measuring it would load its fonts
    if (!onScreen && !run && !reduced.matches && !drawn) return;
    drawn = true;
    if (!onScreen || document.hidden || reduced.matches) stop();
    else void start();
  };
  // --w changes on phones (styles/small.css), so it is read each time
  const fit = () => {
    const width = Number(getComputedStyle(host).getPropertyValue('--w'));
    if (width && host.clientWidth) host.style.setProperty('--scale', String(host.clientWidth / width));
  };
  const ro = new ResizeObserver(fit);
  fit();
  ro.observe(host);

  const io = new IntersectionObserver((entries) => {
    onScreen = entries[entries.length - 1].isIntersecting;
    update();
  });
  io.observe(host);
  host.addEventListener(
    PAUSE,
    (e) => {
      paused = (e as CustomEvent<boolean>).detail;
      flag(stage, 'paused', paused);
      if (paused) return;
      const waiting = release;
      release = [];
      waiting.forEach((done) => done());
    },
    { signal: life },
  );
  document.addEventListener('visibilitychange', update, { signal: life });
  reduced.addEventListener('change', update, { signal: life });
  life.addEventListener('abort', () => {
    io.disconnect();
    ro.disconnect();
    stop();
  });
}

/** Sizes and places a screen's scroll bar for where it is scrolled to */
export function placeThumb(el: HTMLElement) {
  const h = el.clientHeight;
  const total = el.scrollHeight;
  const size = total > h ? Math.max(24, (h / total) * h) : 0;
  const y = total > h ? (el.scrollTop / (total - h)) * (h - size) : 0;
  el.parentElement!.style.setProperty('--ss-thumb-h', `${size}px`);
  el.parentElement!.style.setProperty('--ss-thumb-y', `${y}px`);
}
