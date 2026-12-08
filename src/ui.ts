import type { Archetype } from './creature';
import { PARENTS, type Parent } from './creature/archetypes/hybride';
import { PALETTE_NAMES, paletteSwatch } from './palettes';
import './ui.css';

/**
 * The interface: the specimen's name top left, a small dock at the bottom and three icons bottom
 * right (still, advanced settings, help). Every creature is a cross of two archetypes: one gives
 * the body, the other the coat (the same one twice gives the pure archetype). The dock shows both
 * with a lock each: a new creature draws again what is not locked. Everything fades out when the
 * pointer rests, and comes back when it moves. The lil-gui panel (gui.ts) stays for the advanced
 * settings, hidden until asked for.
 */

export const TYPE_NAMES: Record<Archetype, string> = {
  anemone: 'Anemone',
  straws: 'Straws',
  helix: 'Helix',
  pompom: 'Pompom',
  dendrite: 'Dendrite',
  medusa: 'Medusa',
  urchin: 'Urchin',
  chenille: 'Caterpillar',
  arche: 'Arch',
  volants: 'Frills',
  ecailles: 'Scales',
  trompe: 'Trunk',
  hybride: 'Hybrid',
};

const PALETTE_LABELS: Record<string, string> = {
  lavande: 'Lavender',
  corail: 'Coral',
  citron: 'Lemon',
  lagon: 'Lagoon',
  corolle: 'Corolla',
  nacre: 'Nacre',
  calice: 'Calyx',
  peche: 'Peach',
};
export const paletteLabel = (name: string) => PALETTE_LABELS[name] ?? name.charAt(0).toUpperCase() + name.slice(1);

/** The two genes of a creature: the archetype whose body it grows, and the one whose coat it wears. */
export type Slot = 'body' | 'coat';
export const SLOTS: readonly Slot[] = ['body', 'coat'];

export interface UiHooks {
  /** An archetype asked for a slot (locks it), or 'auto' (unlocks it); brings a new creature. */
  setGene(slot: Slot, value: Parent | 'auto'): void;
  /** Locks the slot on its current archetype, or unlocks it. */
  toggleLock(slot: Slot): void;
  /** Body and coat trade places (same seed). */
  swap(): void;
  /** The palette asked for ('auto' = the creature's own). */
  setPalette(name: string): void;
  newCreature(): void;
  exportPNG(): void;
  toggleSettings(): boolean;
}

export interface UiState {
  seed: number;
  body: Parent;
  coat: Parent;
  /** The slots kept for the next creatures. */
  locked: Record<Slot, boolean>;
  paletteName: string;
  /** What was asked for, as opposed to what the seed gave. */
  askedPalette: string;
  dark: boolean;
}

const ICONS = {
  locked: '<svg viewBox="0 0 16 16"><rect x="3.5" y="7.5" width="9" height="6" rx="1.5"/><path d="M5.5 7.5V5.5a2.5 2.5 0 0 1 5 0v2"/></svg>',
  unlocked: '<svg viewBox="0 0 16 16"><rect x="3.5" y="7.5" width="9" height="6" rx="1.5"/><path d="M5.5 7.5V5.5a2.5 2.5 0 0 1 4.9-.7"/></svg>',
  swap: '<svg viewBox="0 0 16 16"><path d="M3 5.5h9.5M10.5 3.2l2.2 2.3-2.2 2.3"/><path d="M13 10.5H3.5M5.5 8.2l-2.2 2.3 2.2 2.3"/></svg>',
  renew: '<svg viewBox="0 0 16 16"><path d="M13 8a5 5 0 1 1-1.5-3.6"/><path d="M11.8 1.8v2.8H9"/></svg>',
  still: '<svg viewBox="0 0 16 16"><rect x="2" y="4" width="12" height="9" rx="1.5"/><circle cx="8" cy="8.5" r="2.3"/><path d="M5.5 4 6.5 2.5h3L10.5 4"/></svg>',
  settings: '<svg viewBox="0 0 16 16"><path d="M2.5 4.5h5M10.5 4.5h3M2.5 11.5h2M7.5 11.5h6"/><circle cx="9" cy="4.5" r="1.5"/><circle cx="6" cy="11.5" r="1.5"/></svg>',
  help: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/><path d="M6.3 6.4a1.8 1.8 0 1 1 2.5 1.7c-.5.2-.8.6-.8 1.1v.4"/><circle cx="8" cy="11.6" r=".4" class="dot"/></svg>',
};

const SLOT_TEXT: Record<Slot, { label: string; pick: string }> = {
  body: { label: 'Body', pick: 'The body it grows' },
  coat: { label: 'Coat', pick: 'The coat it wears' },
};

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', html = '') => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
};

/** A palette as a small disc: its main colour, its secondary and its accent, round its backdrop. */
function swatch(name: string): HTMLElement {
  const p = paletteSwatch(name);
  const s = el('span', 'swatch');
  s.style.background = `conic-gradient(${p.p1} 0 40%, ${p.p2} 0 70%, ${p.p3} 0 88%, ${p.p4} 0)`;
  s.style.setProperty('--ring', p.bg);
  return s;
}

const IDLE_MS = 3200;

export function buildUi(h: UiHooks) {
  const root = el('div', 'cm-ui');
  root.setAttribute('data-intro', '');

  // ----- title ----------------------------------------------------------------------------
  const title = el('header', 'cm-title');
  const brand = el('div', 'cm-brand', 'Creature Machine');
  const name = el('h1', 'cm-name');
  const meta = el('div', 'cm-meta');
  title.append(brand, name, meta);

  // ----- dock -----------------------------------------------------------------------------
  const dock = el('nav', 'cm-dock');
  dock.setAttribute('aria-label', 'Creature');
  const sep = () => el('span', 'cm-sep');

  // A slot: its archetype (opens the list) and its lock.
  const slots = {} as Record<Slot, { wrap: HTMLElement; pick: HTMLButtonElement; value: HTMLElement; lock: HTMLButtonElement; pop: HTMLElement }>;
  for (const slot of SLOTS) {
    const wrap = el('div', 'cm-slot');
    const pick = el('button', 'cm-btn cm-gene');
    pick.title = slot === 'body' ? 'Choose the body' : 'Choose the coat (← →)';
    const value = el('span', 'cm-gene-value');
    pick.append(el('span', 'cm-gene-label', SLOT_TEXT[slot].label), value);
    const lock = el('button', 'cm-btn cm-icon cm-lock');
    const pop = el('div', 'cm-pop cm-pop-types');
    pop.append(el('div', 'cm-pop-head', SLOT_TEXT[slot].pick));
    const any = el('button', 'cm-opt cm-opt-any', 'Random');
    any.dataset.value = 'auto';
    pop.append(any);
    for (const t of PARENTS) {
      const b = el('button', 'cm-opt', TYPE_NAMES[t]);
      b.dataset.value = t;
      pop.append(b);
    }
    wrap.append(pick, lock);
    slots[slot] = { wrap, pick, value, lock, pop };
    pick.onclick = () => setOpen(pop);
    lock.onclick = () => h.toggleLock(slot);
    pop.onclick = (e) => {
      const v = (e.target as HTMLElement).closest<HTMLElement>('.cm-opt')?.dataset.value;
      if (!v) return;
      setOpen(null);
      h.setGene(slot, v as Parent | 'auto');
    };
  }
  const cross = el('span', 'cm-cross', '×');
  const swap = el('button', 'cm-btn cm-icon cm-swap', ICONS.swap);
  swap.title = 'Swap body and coat (X)';
  const palBtn = el('button', 'cm-btn cm-pal');
  palBtn.title = 'Choose the palette (↑ ↓)';
  const renew = el('button', 'cm-btn cm-renew', `${ICONS.renew}<span>New</span>`);
  renew.title = 'New creature (space)';
  dock.append(slots.body.wrap, cross, slots.coat.wrap, swap, sep(), palBtn, sep(), renew);

  // Palette popover, above the dock.
  const palPop = el('div', 'cm-pop cm-pop-pals');
  const anyPal = el('button', 'cm-opt cm-opt-any', '<span class="swatch swatch-auto"></span><span>Matched</span>');
  anyPal.dataset.value = 'auto';
  anyPal.title = 'Each creature’s own palette';
  palPop.append(anyPal);
  for (const p of PALETTE_NAMES) {
    const b = el('button', 'cm-opt');
    b.dataset.value = p;
    b.append(swatch(p), el('span', '', paletteLabel(p)));
    palPop.append(b);
  }
  dock.append(slots.body.pop, slots.coat.pop, palPop);

  // ----- corner tools ---------------------------------------------------------------------
  const tools = el('div', 'cm-tools');
  const still = el('button', 'cm-btn cm-icon', ICONS.still);
  still.title = 'Save an image';
  const settings = el('button', 'cm-btn cm-icon', ICONS.settings);
  settings.title = 'Advanced settings';
  const help = el('button', 'cm-btn cm-icon', ICONS.help);
  help.title = 'Help';
  tools.append(still, settings, help);

  const helpCard = el(
    'div',
    'cm-help',
    `<h2>Creature Machine</h2>
     <p>Imaginary specimens, generated and animated in real time. Each one crosses two archetypes:
        the body of one, the coat of the other. Lock either to keep it while you draw new ones.</p>
     <dl>
       <dt>Hover</dt><dd>stroke the coat</dd>
       <dt>Click</dt><dd>focus and ripple</dd>
       <dt>Drag · wheel</dt><dd>orbit · zoom</dd>
       <dt>Shift + drag · wheel</dt><dd>move the light · its distance</dd>
       <dt>Space</dt><dd>new creature</dd>
       <dt>← →</dt><dd>coat</dd>
       <dt>X</dt><dd>swap body and coat</dd>
       <dt>↑ ↓</dt><dd>palette</dd>
       <dt>H</dt><dd>hide the interface</dd>
     </dl>`,
  );

  const hint = el('div', 'cm-hint', 'Hover to stroke the coat · click to focus');

  // Covers the frame while a creature is built (the page stalls for a moment).
  const veil = el('div', 'cm-veil');
  // What shows on it when the build takes a while: the loading screen's thread, run by the
  // compositor alone (transform and opacity), so it keeps moving while the page is stalled.
  const growing = el('div', 'cm-growing');
  growing.setAttribute('role', 'status');
  growing.append(el('div', 'cm-thread'), el('div', 'cm-growing-label', 'Growing the specimen…'));
  veil.append(growing);
  root.append(title, dock, tools, helpCard, hint);
  document.body.append(veil, root);

  // ----- behaviour ------------------------------------------------------------------------
  let state: UiState | null = null;
  let open: HTMLElement | null = null;
  function setOpen(pop: HTMLElement | null) {
    // (After an idle spell, a closed popover lets the interface fade again.)
    if (!pop) setTimeout(() => wake());
    open?.classList.remove('open');
    open = pop === open ? null : pop;
    open?.classList.add('open');
    for (const slot of SLOTS) slots[slot].pick.classList.toggle('active', open === slots[slot].pop);
    palBtn.classList.toggle('active', open === palPop);
    helpCard.classList.toggle('open', open === helpCard);
    help.classList.toggle('active', open === helpCard);
  }
  const step = <T,>(list: readonly T[], current: T, d: number) => list[(list.indexOf(current) + d + list.length) % list.length];

  palBtn.onclick = () => setOpen(palPop);
  help.onclick = () => setOpen(helpCard);
  swap.onclick = () => h.swap();
  renew.onclick = () => h.newCreature();
  still.onclick = () => h.exportPNG();
  settings.onclick = () => settings.classList.toggle('active', h.toggleSettings());
  palPop.onclick = (e) => {
    const v = (e.target as HTMLElement).closest<HTMLElement>('.cm-opt')?.dataset.value;
    if (!v) return;
    setOpen(null);
    h.setPalette(v);
  };
  // A click anywhere else closes what is open.
  window.addEventListener('pointerdown', (e) => {
    if (open && !(e.target as HTMLElement).closest('.cm-dock, .cm-help, .cm-tools')) setOpen(null);
  });

  // Fades out when the pointer rests (not while something is open or hovered).
  let idleTimer = 0;
  let hovering = false;
  const wake = () => {
    root.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = window.setTimeout(() => {
      if (!open && !hovering) root.classList.add('idle');
    }, IDLE_MS);
  };
  root.addEventListener('pointerover', (e) => (hovering = !!(e.target as HTMLElement).closest('.cm-dock, .cm-tools, .cm-help')));
  root.addEventListener('pointerout', () => (hovering = false));
  window.addEventListener('pointermove', wake, { passive: true });
  window.addEventListener('pointerdown', wake, { passive: true });
  window.addEventListener('keydown', (e) => {
    wake();
    if (e.code === 'Escape' && open) setOpen(null);
  });
  // The first hint goes after a while, or at the first touch of the creature.
  const dropHint = () => hint.classList.add('gone');
  setTimeout(dropHint, 9000);
  window.addEventListener('pointerdown', dropHint, { once: true });

  return {
    /** Shows the interface for the first time (once the loading screen lifts). */
    reveal() {
      requestAnimationFrame(() => root.removeAttribute('data-intro'));
      wake();
    },
    update(s: UiState) {
      const changed = !state || state.seed !== s.seed || state.body !== s.body || state.coat !== s.coat;
      state = s;
      document.body.classList.toggle('cm-dark', s.dark);
      const pure = s.body === s.coat;
      name.textContent = pure ? TYPE_NAMES[s.body] : `${TYPE_NAMES[s.body]} × ${TYPE_NAMES[s.coat]}`;
      meta.textContent = `Specimen no. ${s.seed.toLocaleString('en-US')}  ·  ${paletteLabel(s.paletteName)}`;
      if (changed) {
        // The name comes in again for a new creature.
        title.classList.remove('fresh');
        void title.offsetWidth;
        title.classList.add('fresh');
      }
      for (const slot of SLOTS) {
        const { wrap, value, lock, pop } = slots[slot];
        const gene = s[slot], locked = s.locked[slot];
        value.textContent = TYPE_NAMES[gene];
        wrap.classList.toggle('locked', locked);
        lock.innerHTML = locked ? ICONS.locked : ICONS.unlocked;
        lock.title = locked ? `${SLOT_TEXT[slot].label} kept: unlock` : `Keep this ${SLOT_TEXT[slot].label.toLowerCase()} for the next creatures`;
        lock.setAttribute('aria-pressed', String(locked));
        for (const o of pop.querySelectorAll<HTMLElement>('.cm-opt')) o.classList.toggle('current', locked ? o.dataset.value === gene : o.dataset.value === 'auto');
      }
      swap.disabled = pure;
      palBtn.replaceChildren(swatch(s.paletteName), el('span', '', s.askedPalette === 'auto' ? 'Matched' : paletteLabel(s.paletteName)));
      for (const o of palPop.querySelectorAll<HTMLElement>('.cm-opt')) o.classList.toggle('current', o.dataset.value === s.askedPalette);
    },
    /** Steps the palette (keyboard). */
    stepPalette(d: number) {
      if (!state) return;
      const list = ['auto', ...PALETTE_NAMES];
      h.setPalette(step(list, state.askedPalette, d));
    },
    /** Steps the coat through the archetypes (keyboard), and keeps it. */
    stepCoat(d: number) {
      if (state) h.setGene('coat', step(PARENTS, state.coat, d));
    },
    /** Covers the frame, runs `work` once the cover is up, and uncovers it. */
    async veiled(work: () => void) {
      veil.style.background = getComputedStyle(document.body).backgroundColor;
      veil.classList.add('on');
      await new Promise((r) => setTimeout(r, 240));
      // (A frame for the cover to be painted at full before the page stalls.)
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      work();
      // (After two frames of the new creature, so the first one, slower, is out of sight.)
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      veil.classList.remove('on');
    },
    setVisible(on: boolean) {
      root.style.display = on ? '' : 'none';
    },
    get visible() {
      return root.style.display !== 'none';
    },
    setSettingsActive(on: boolean) {
      settings.classList.toggle('active', on);
    },
  };
}

export type Ui = ReturnType<typeof buildUi>;
