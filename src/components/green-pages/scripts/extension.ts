// What the five product scenes share: the state of the browser with the draft
// in it (parts/Browser.astro) and of the extension's panel (parts/Panel.astro).
import { flag, placeThumb, type Act } from './stage';
import { roll } from './roll';

export const HOME = { x: 300, y: 424 };
export const CITATION = ' (Appleseed and Schmidt, 2017)';

export interface BrowserState {
  /** The draft's matching passages are marked */
  lit?: boolean;
  /** The burns passage is the one open in the panel */
  active?: boolean;
  /** How much of the citation is in the draft, in characters */
  cite?: number;
  /** The citation has just landed */
  fresh?: boolean;
  /** The page is reloading */
  blank?: boolean;
}

export function bindBrowser(stage: HTMLElement) {
  const marks = stage.querySelectorAll('.gx-hl');
  const burns = stage.querySelector('[data-target="mark-burns"]');
  const badge = stage.querySelector('.gx-ext__n');
  const blank = stage.querySelector('.gx-blank');
  const citation = stage.querySelector<HTMLElement>('.gx-cite')!;
  const paragraph = citation.closest('p')!;
  const after = stage.querySelector('.gx-art__rest')!;
  let cited = 0;

  return (s: BrowserState) => {
    marks.forEach((el) => flag(el, 'lit', s.lit ?? true));
    flag(badge, 'on', s.lit ?? true);
    flag(burns, 'active', s.active ?? true);
    flag(blank, 'on', s.blank ?? false);
    flag(citation, 'new', s.fresh ?? false);

    const cite = s.cite ?? 0;
    if (cite === cited) return;
    const height = paragraph.offsetHeight;
    citation.hidden = !cite;
    citation.textContent = CITATION.slice(0, cite);
    const grown = paragraph.offsetHeight - height;
    // The citation can add a line; what follows it moves down, not jumps
    if (grown > 0 && cite === cited + 1)
      after.animate([{ translate: `0 ${-grown}px` }, { translate: '0 0' }], { duration: 280, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
    cited = cite;
  };
}

export type View = 'welcome' | 'access' | 'scanning' | 'home' | 'passage' | 'paper' | 'articlecheck' | 'profile' | 'unverified' | 'score' | 'compose' | 'sent';

export interface PanelState {
  view: View;
  open?: boolean;
  /** Reading steps finished, 0 to 3 */
  step?: number;
  cited?: boolean;
  saved?: boolean;
  /** The "Ask a question" starter has filled the message in */
  asked?: boolean;
  toast?: boolean;
}

export function bindPanel(stage: HTMLElement) {
  const all = (selector: string) => [...stage.querySelectorAll<HTMLElement>(selector)];
  const panel = stage.querySelector('.gx-panel');
  const toast = stage.querySelector('.gx-toast');
  const screens = all('.gx-view');
  const steps = all('.gx-steps li');
  const saveIcon = stage.querySelector('[data-target="save"] .gp-icon');
  const saveLabel = stage.querySelector<HTMLElement>('[data-target="save"] .ss-roll');
  const citeLabels = all('[data-target="cite-btn"] .ss-states__item');
  const fields = all('.gx-in > span');

  return (s: PanelState) => {
    flag(panel, 'on', s.open ?? true);
    flag(toast, 'on', s.toast ?? false);
    for (const screen of screens) {
      const on = screen.dataset.view === s.view;
      if (on && !screen.hasAttribute('data-on')) {
        // A screen always opens at its top
        const body = screen.querySelector<HTMLElement>('.ss-scroll')!;
        body.scrollTop = 0;
        placeThumb(body);
      }
      flag(screen, 'on', on);
    }
    steps.forEach((li, i) => (li.dataset.s = (s.step ?? 0) > i ? 'done' : s.step === i ? 'busy' : 'wait'));
    flag(saveIcon, 'fill', s.saved ?? false);
    roll(saveLabel, s.saved ? 'Saved' : 'Save contact');
    citeLabels.forEach((el) => flag(el, 'on', (el.dataset.state === 'cited') === (s.cited ?? false)));
    fields.forEach((el) => flag(el, 'on', el.hasAttribute('data-hint') !== (s.asked ?? false)));
  };
}

/** Scroll a screen from its top until `target` sits `offset` below the header.
    It stops on a multiple of 5, a whole pixel at 704 wide, so nothing hops as it lands. */
export async function scrollTo<S>(a: Act<S>, screen: string, target: string, duration: number, offset = 8) {
  const y = a.rect(target).y - a.rect(screen).y - offset;
  await a.scroll(screen, Math.round(y / 5) * 5, duration);
}
