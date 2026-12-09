import type { Archetype } from './creature';
import { BODIES, BODY_KINDS, ELEMENT_KINDS, ELEMENTS, LAYOUT_KINDS, LAYOUTS, layoutFits, trunkFits, MAX_ELEMENTS, type BodyKind, type Layout } from './creature/mix/catalog';
import type { CoatKind } from './creature/mix/coats';
import { PALETTE_NAMES, paletteSwatch } from './palettes';
import './ui.css';

/**
 * The interface: the creature's name top left, a small dock at the bottom and four icons top
 * right (specimens from the film — hidden for now, SHOW_SPECIMENS —, still, advanced settings —
 * only with ?advanced in the URL, SHOW_SETTINGS —, help). A creature is composed: a body
 * that sets its overall shape, and the kinds of element grown on it (mix/catalog.ts). The dock
 * shows both, each with a lock: a new creature draws again what is not locked. The film's own
 * specimens are apart, in their own list; while one is shown the dock names it instead. Everything
 * fades out when the pointer rests, and comes back when it moves. The lil-gui panel (gui.ts) stays
 * for the advanced settings, hidden until asked for.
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

/** The parts of a composition that can be locked. */
export type Slot = 'body' | 'elements';

/**
 * Whether the corner offers the list of the film's specimens (hidden for now at the owner's
 * request, 2026-12-08; links naming one, #type=…, still show it, the dock naming it).
 */
const SHOW_SPECIMENS = false;
// The advanced settings button shows only when the page is opened with ?advanced (a query, not
// the hash: the hash is rewritten with every creature).
const SHOW_SETTINGS = new URLSearchParams(location.search).has('advanced');

/** The film's specimens, in the list apart. */
export const SPECIMENS = (Object.keys(TYPE_NAMES) as Archetype[]).filter((a) => a !== 'hybride');

export interface UiHooks {
  /** A body asked for (locks it), or 'auto' (unlocks it). */
  setBody(value: BodyKind | 'auto'): void;
  /** The elements asked for, first the leading one (locks them). */
  setElements(list: CoatKind[]): void;
  /** How many of what the body counts (its buds, arms…), or 'auto' (drawn). */
  setCount(value: number | 'auto'): void;
  /** A trunk rising from the body (solid and coated, or hollow and bare), or none. */
  setTrunk(kind: 'solid' | 'hollow' | null): void;
  /** The layout asked for (kept for the next creatures), or 'auto' (each draws its own). */
  setLayout(value: Layout | 'auto'): void;
  /** The range of sizes of one kind of element, as factors ([1, 1]: as the seed builds it). */
  setSize(kind: CoatKind, range: [number, number]): void;
  /** A factor on the share of the body one kind of element takes (1: as the layout gives it). */
  setShare(kind: CoatKind, factor: number): void;
  /** Builds the changes waiting in the dock, all at once. */
  apply(): void;
  /** Drops the changes waiting in the dock. */
  discard(): void;
  /** Locks a part on what it is now, or unlocks it. */
  toggleLock(slot: Slot): void;
  /** Shows a specimen of the film (a new seed of it), or goes back to composing (null). */
  setSpecimen(a: Archetype | null): void;
  /** The palette asked for ('auto' = the creature's own). */
  setPalette(name: string): void;
  newCreature(): void;
  exportPNG(): void;
  toggleSettings(): boolean;
}

export interface UiState {
  seed: number;
  /** The film's specimen shown, or null for a composed creature. */
  specimen: Archetype | null;
  body: BodyKind | null;
  elements: CoatKind[];
  /** How many of what the body counts it has (null: it counts nothing), and whether that was asked for. */
  count: number | null;
  countAsked: boolean;
  trunk: 'solid' | 'hollow' | null;
  /** The layout the creature has, and the one asked for. */
  layout: Layout | null;
  askedLayout: Layout | 'auto';
  /** The parts kept for the next creatures. */
  locked: Record<Slot, boolean>;
  paletteName: string;
  /** What was asked for, as opposed to what the seed gave. */
  askedPalette: string;
  /** The size range asked for each kind of element (absent: [1, 1]). */
  sizes: Partial<Record<CoatKind, [number, number]>>;
  /** The share factor asked for each kind of element (absent: 1). */
  shares: Partial<Record<CoatKind, number>>;
  /** Changes are waiting to be applied: the dock shows them, the creature is still the old one. */
  pending: boolean;
  dark: boolean;
}

/** The size factors a slider spans. */
const SIZE_MIN = 0.3, SIZE_MAX = 2, SIZE_STEP = 0.05;
const fmtSize = (x: number) => `×${(+x.toFixed(2)).toString()}`;
const isDefault = (r?: [number, number]) => !r || (r[0] === 1 && r[1] === 1);
/** The share factors the share slider steps through, 1 in the middle. */
const SHARES = [0.25, 0.33, 0.5, 0.67, 1, 1.5, 2, 3, 4];
const shareStep = (w: number) => SHARES.reduce((best, x, i) => (Math.abs(Math.log(x / w)) < Math.abs(Math.log(SHARES[best] / w)) ? i : best), 4);

/** "Cluster of Tubes & Frills", "Star of Cups, Beads & Fur". */
export function compositionName(body: BodyKind, elements: CoatKind[]) {
  const names = elements.map((e) => ELEMENTS[e].label);
  return `${BODIES[body].label} of ${names.length > 1 ? `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}` : names[0]}`;
}

const ICONS = {
  locked: '<svg viewBox="0 0 16 16"><rect x="3.5" y="7.5" width="9" height="6" rx="1.5"/><path d="M5.5 7.5V5.5a2.5 2.5 0 0 1 5 0v2"/></svg>',
  unlocked: '<svg viewBox="0 0 16 16"><rect x="3.5" y="7.5" width="9" height="6" rx="1.5"/><path d="M5.5 7.5V5.5a2.5 2.5 0 0 1 4.9-.7"/></svg>',
  add: '<svg viewBox="0 0 16 16"><path d="M8 3.5v9M3.5 8h9"/></svg>',
  remove: '<svg viewBox="0 0 16 16"><path d="M5 5l6 6M11 5l-6 6"/></svg>',
  specimens: '<svg viewBox="0 0 16 16"><path d="M3 2.5h7.5L13 5v8.5H3z"/><path d="M10.5 2.5V5H13"/><circle cx="8" cy="9" r="2.2"/></svg>',
  renew: '<svg viewBox="0 0 16 16"><path d="M13 8a5 5 0 1 1-1.5-3.6"/><path d="M11.8 1.8v2.8H9"/></svg>',
  still: '<svg viewBox="0 0 16 16"><rect x="2" y="4" width="12" height="9" rx="1.5"/><circle cx="8" cy="8.5" r="2.3"/><path d="M5.5 4 6.5 2.5h3L10.5 4"/></svg>',
  settings: '<svg viewBox="0 0 16 16"><path d="M2.5 4.5h5M10.5 4.5h3M2.5 11.5h2M7.5 11.5h6"/><circle cx="9" cy="4.5" r="1.5"/><circle cx="6" cy="11.5" r="1.5"/></svg>',
  apply: '<svg viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-7"/></svg>',
  help: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/><path d="M6.3 6.4a1.8 1.8 0 1 1 2.5 1.7c-.5.2-.8.6-.8 1.1v.4"/><circle cx="8" cy="11.6" r=".4" class="dot"/></svg>',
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
  const lockBtn = (slot: Slot) => {
    const b = el('button', 'cm-btn cm-icon cm-lock');
    b.onclick = () => h.toggleLock(slot);
    return b;
  };

  // The body: its name (opens the catalog) and its lock.
  const bodySlot = el('div', 'cm-slot');
  const bodyPick = el('button', 'cm-btn cm-gene');
  bodyPick.title = 'Choose the body (← →)';
  const bodyValue = el('span', 'cm-gene-value');
  bodyPick.append(el('span', 'cm-gene-label', 'Body'), bodyValue);
  const bodyLock = lockBtn('body');
  // Its shape: how many of what it counts (− n arms +, the number back to auto), and a trunk.
  const countChip = el('span', 'cm-chip cm-count');
  const less = el('button', 'cm-chip-step', '−'), more = el('button', 'cm-chip-step', '+');
  const countValue = el('button', 'cm-chip-label');
  countChip.append(less, countValue, more);
  const trunkChip = el('span', 'cm-chip cm-trunk');
  // (Off: + trunk adds the hollow one. On: its name switches hollow / solid, × takes it off.)
  const trunkBtn = el('button', 'cm-chip-label');
  const trunkX = el('button', 'cm-chip-x', ICONS.remove);
  trunkX.title = 'Take the trunk off';
  trunkChip.append(trunkBtn, trunkX);
  trunkBtn.onclick = () => h.setTrunk(state?.trunk === 'hollow' ? 'solid' : 'hollow');
  trunkX.onclick = () => h.setTrunk(null);
  /** The count to step from: the creature's, or mid-range for a body not built yet. */
  const countNow = () => {
    const c = state?.body ? BODIES[state.body].count : undefined;
    return state?.count ?? (c ? Math.round((c.min + c.max) / 2) : null);
  };
  less.onclick = () => { const n = countNow(); if (n != null) h.setCount(state?.count == null ? n : n - 1); };
  more.onclick = () => { const n = countNow(); if (n != null) h.setCount(state?.count == null ? n : n + 1); };
  countValue.onclick = () => state?.countAsked && h.setCount('auto');
  bodySlot.append(bodyPick, countChip, trunkChip, bodyLock);

  // The elements: one chip each (click: replace it, ×: take it off), + to add one, and a lock.
  const elSlot = el('div', 'cm-slot cm-elements');
  const elHead = el('span', 'cm-gene-label cm-el-label', 'Elements');
  const chips = el('div', 'cm-chips');
  const addBtn = el('button', 'cm-btn cm-icon cm-add', ICONS.add);
  addBtn.title = 'Add an element';
  const elLock = lockBtn('elements');
  elSlot.append(elHead, chips, addBtn, elLock);

  // The layout: how the elements share the body ("auto": each creature draws its own).
  const layoutPick = el('button', 'cm-btn cm-gene cm-layout');
  layoutPick.title = 'How the elements share the body';
  const layoutValue = el('span', 'cm-gene-value');
  layoutPick.append(el('span', 'cm-gene-label', 'Layout'), layoutValue);

  // While a specimen of the film is shown: its name, and the way back to composing.
  const specSlot = el('div', 'cm-slot cm-spec');
  const specPick = el('button', 'cm-btn cm-gene');
  specPick.title = 'Specimens from the film';
  const specValue = el('span', 'cm-gene-value');
  specPick.append(el('span', 'cm-gene-label', 'Film specimen'), specValue);
  const specBack = el('button', 'cm-btn cm-back', 'Compose');
  specBack.title = 'Back to composing a creature';
  specSlot.append(specPick, specBack);

  const palBtn = el('button', 'cm-btn cm-pal');
  palBtn.title = 'Choose the palette (↑ ↓)';
  const renew = el('button', 'cm-btn cm-renew', `${ICONS.renew}<span>New</span>`);
  renew.title = 'New creature (space)';
  // Changes are gathered, then built at once: Apply (Enter) and the way to drop them.
  const applySlot = el('div', 'cm-slot cm-apply-slot');
  const applyBtn = el('button', 'cm-btn cm-apply', `${ICONS.apply}<span>Apply</span>`);
  applyBtn.title = 'Build the creature with these changes (Enter)';
  const discardBtn = el('button', 'cm-btn cm-icon cm-discard', ICONS.remove);
  discardBtn.title = 'Drop the changes (Esc)';
  applySlot.append(applyBtn, discardBtn);
  applyBtn.onclick = () => h.apply();
  discardBtn.onclick = () => h.discard();
  dock.append(bodySlot, elSlot, layoutPick, specSlot, sep(), palBtn, sep(), applySlot, renew);

  // Popovers, above the dock.
  const bodyPop = el('div', 'cm-pop cm-pop-types cm-pop-bodies');
  bodyPop.append(el('div', 'cm-pop-head', 'The body: its overall shape'));
  const anyBody = el('button', 'cm-opt cm-opt-any', 'Random');
  anyBody.dataset.value = 'auto';
  bodyPop.append(anyBody);
  for (const k of BODY_KINDS) {
    const b = el('button', 'cm-opt cm-opt-body', `<span class="cm-opt-name">${BODIES[k].label}</span><span class="cm-opt-hint">${BODIES[k].hint}</span>`);
    b.dataset.value = k;
    bodyPop.append(b);
  }
  const elPop = el('div', 'cm-pop cm-pop-types cm-pop-elements');
  // When a chip is opened: the range of sizes of its elements, then the kinds to replace it with.
  const sizeBox = el('div', 'cm-size');
  const sizeHead = el('div', 'cm-pop-head');
  const sizeRow = (label: string) => {
    const row = el('label', 'cm-size-row');
    const input = el('input');
    Object.assign(input, { type: 'range', min: String(SIZE_MIN), max: String(SIZE_MAX), step: String(SIZE_STEP) });
    const value = el('span', 'cm-size-value');
    row.append(el('span', 'cm-size-label', label), input, value);
    return { row, input, value };
  };
  const sizeLo = sizeRow('min'), sizeHi = sizeRow('max');
  // (And its share of the body, against the other elements: shown when there are others.)
  const share = sizeRow('share');
  Object.assign(share.input, { min: '0', max: String(SHARES.length - 1), step: '1' });
  share.row.title = 'How much of the body this element takes, against the others';
  const sizeReset = el('button', 'cm-btn cm-size-reset', 'Reset');
  sizeReset.title = 'Back to the sizes and share the seed draws';
  sizeBox.append(sizeHead, sizeLo.row, sizeHi.row, share.row, sizeReset);
  const elPopHead = el('div', 'cm-pop-head');
  elPop.append(sizeBox, elPopHead);
  for (const k of ELEMENT_KINDS) {
    const b = el('button', 'cm-opt', ELEMENTS[k].label);
    b.dataset.value = k;
    elPop.append(b);
  }
  const layoutPop = el('div', 'cm-pop cm-pop-types cm-pop-bodies cm-pop-layouts');
  layoutPop.append(el('div', 'cm-pop-head', 'Layout: how the elements share the body'));
  const anyLayout = el('button', 'cm-opt cm-opt-any', 'Auto');
  anyLayout.dataset.value = 'auto';
  anyLayout.title = 'Each creature draws one that suits its body';
  layoutPop.append(anyLayout);
  for (const k of LAYOUT_KINDS) {
    const b = el('button', 'cm-opt cm-opt-body', `<span class="cm-opt-name">${LAYOUTS[k].label}</span><span class="cm-opt-hint">${LAYOUTS[k].hint}</span>`);
    b.dataset.value = k;
    layoutPop.append(b);
  }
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
  dock.append(bodyPop, elPop, layoutPop, palPop);

  // ----- corner tools ---------------------------------------------------------------------
  const tools = el('div', 'cm-tools');
  const specimens = el('button', 'cm-btn cm-icon', ICONS.specimens);
  specimens.title = 'Specimens from the film';
  const still = el('button', 'cm-btn cm-icon', ICONS.still);
  still.title = 'Save an image';
  const settings = el('button', 'cm-btn cm-icon', ICONS.settings);
  settings.title = 'Advanced settings';
  const help = el('button', 'cm-btn cm-icon', ICONS.help);
  help.title = 'Help';
  tools.append(...(SHOW_SPECIMENS ? [specimens] : []), still, ...(SHOW_SETTINGS ? [settings] : []), help);

  const specCard = el('div', 'cm-help cm-specimens');
  specCard.append(el('h2', '', 'Specimens from the film'), el('p', '', 'The creatures the machine was first built after, each grown whole. Composed creatures borrow their bodies and elements.'));
  const specList = el('div', 'cm-spec-list');
  for (const a of SPECIMENS) {
    const b = el('button', 'cm-opt', TYPE_NAMES[a]);
    b.dataset.value = a;
    specList.append(b);
  }
  specCard.append(specList);

  const helpCard = el(
    'div',
    'cm-help',
    `<h2>Creature Machine</h2>
     <p>Imaginary creatures, generated and animated in real time. Pick a body for the overall shape,
        then the elements that grow on it (click one for its size range); lock either to keep it
        while you draw new ones. Changes gather in the dock until you apply them.</p>
     <dl>
       <dt>Hover</dt><dd>stroke the coat</dd>
       <dt>Click</dt><dd>focus and ripple</dd>
       <dt>Drag · wheel</dt><dd>orbit · zoom</dd>
       <dt>Shift + drag · wheel</dt><dd>move the light · its distance</dd>
       <dt>Enter · Esc</dt><dd>apply · drop the changes</dd>
       <dt>Space</dt><dd>new creature</dd>
       <dt>← →</dt><dd>body</dd>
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
  root.append(title, dock, tools, specCard, helpCard, hint);
  document.body.append(veil, root);

  // ----- behaviour ------------------------------------------------------------------------
  let state: UiState | null = null;
  let open: HTMLElement | null = null;
  /** In the elements' popover: the chip being replaced, or -1 to add one. */
  let replacing = -1;
  function setOpen(pop: HTMLElement | null) {
    // (After an idle spell, a closed popover lets the interface fade again.)
    if (!pop) setTimeout(() => wake());
    open?.classList.remove('open');
    open = pop === open ? null : pop;
    open?.classList.add('open');
    bodyPick.classList.toggle('active', open === bodyPop);
    layoutPick.classList.toggle('active', open === layoutPop);
    addBtn.classList.toggle('active', open === elPop && replacing < 0);
    chips.querySelectorAll<HTMLElement>('.cm-chip').forEach((c, i) => c.classList.toggle('active', open === elPop && replacing === i));
    palBtn.classList.toggle('active', open === palPop);
    specPick.classList.toggle('active', open === specCard);
    specimens.classList.toggle('active', open === specCard);
    helpCard.classList.toggle('open', open === helpCard);
    specCard.classList.toggle('open', open === specCard);
    help.classList.toggle('active', open === helpCard);
  }
  const step = <T,>(list: readonly T[], current: T, d: number) => list[(list.indexOf(current) + d + list.length) % list.length];
  const pickOf = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>('.cm-opt')?.dataset.value;

  /** Opens the elements' popover to replace chip i, or to add one (-1). */
  const openElements = (i: number) => {
    if (open === elPop && replacing === i) return setOpen(null);
    replacing = i;
    const els = state?.elements ?? [];
    elPopHead.textContent = i < 0 ? 'Add an element' : `Replace ${ELEMENTS[els[i]].label} with`;
    sizeBox.hidden = i < 0;
    if (i >= 0) showSize(els[i]);
    for (const o of elPop.querySelectorAll<HTMLElement>('.cm-opt')) {
      const k = o.dataset.value as CoatKind, at = els.indexOf(k);
      o.classList.toggle('current', at >= 0);
      (o as HTMLButtonElement).disabled = at >= 0 && at !== i;
    }
    // (Already open for another chip: closed and opened again, for the marks.)
    if (open === elPop) setOpen(null);
    setOpen(elPop);
  };

  /** The size sliders on the range of this kind. */
  const showSize = (k: CoatKind) => {
    const [lo, hi] = state?.sizes[k] ?? [1, 1];
    const w = state?.shares[k] ?? 1, others = (state?.elements.length ?? 0) > 1;
    sizeHead.textContent = `${others ? 'Size and share' : 'Size'} of the ${ELEMENTS[k].label.toLowerCase()}`;
    sizeLo.input.value = String(lo);
    sizeHi.input.value = String(hi);
    sizeLo.value.textContent = fmtSize(lo);
    sizeHi.value.textContent = fmtSize(hi);
    share.row.hidden = !others;
    share.input.value = String(shareStep(w));
    share.value.textContent = fmtSize(w);
    sizeReset.disabled = lo === 1 && hi === 1 && w === 1;
  };
  const sizeKind = () => (state && replacing >= 0 ? state.elements[replacing] : undefined);
  // (While dragging: the other end follows so that min ≤ max; the range is sent on release.)
  const onSlide = (moved: 'lo' | 'hi') => {
    let lo = Number(sizeLo.input.value), hi = Number(sizeHi.input.value);
    if (lo > hi) moved === 'lo' ? (hi = lo) : (lo = hi);
    sizeLo.input.value = String(lo);
    sizeHi.input.value = String(hi);
    sizeLo.value.textContent = fmtSize(lo);
    sizeHi.value.textContent = fmtSize(hi);
    return [lo, hi] as [number, number];
  };
  sizeLo.input.oninput = () => onSlide('lo');
  sizeHi.input.oninput = () => onSlide('hi');
  sizeLo.input.onchange = () => { const k = sizeKind(); if (k) h.setSize(k, onSlide('lo')); };
  sizeHi.input.onchange = () => { const k = sizeKind(); if (k) h.setSize(k, onSlide('hi')); };
  share.input.oninput = () => (share.value.textContent = fmtSize(SHARES[Number(share.input.value)]));
  share.input.onchange = () => { const k = sizeKind(); if (k) h.setShare(k, SHARES[Number(share.input.value)]); };
  sizeReset.onclick = () => {
    const k = sizeKind();
    if (!k) return;
    h.setSize(k, [1, 1]);
    h.setShare(k, 1);
  };

  bodyPick.onclick = () => setOpen(bodyPop);
  layoutPick.onclick = () => setOpen(layoutPop);
  layoutPop.onclick = (e) => {
    const v = pickOf(e);
    if (!v) return;
    setOpen(null);
    h.setLayout(v as Layout | 'auto');
  };
  addBtn.onclick = () => openElements(-1);
  specPick.onclick = () => setOpen(specCard);
  specimens.onclick = () => setOpen(specCard);
  specBack.onclick = () => h.setSpecimen(null);
  palBtn.onclick = () => setOpen(palPop);
  help.onclick = () => setOpen(helpCard);
  renew.onclick = () => h.newCreature();
  still.onclick = () => h.exportPNG();
  settings.onclick = () => settings.classList.toggle('active', h.toggleSettings());
  bodyPop.onclick = (e) => {
    const v = pickOf(e);
    if (!v) return;
    setOpen(null);
    h.setBody(v as BodyKind | 'auto');
  };
  elPop.onclick = (e) => {
    const v = pickOf(e) as CoatKind | undefined;
    if (!v || !state) return;
    setOpen(null);
    const list = [...state.elements];
    if (replacing < 0) list.push(v);
    else list[replacing] = v;
    h.setElements(list);
  };
  specList.onclick = (e) => {
    const v = pickOf(e);
    if (!v) return;
    setOpen(null);
    h.setSpecimen(v as Archetype);
  };
  palPop.onclick = (e) => {
    const v = pickOf(e);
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
    if (e.code === 'Escape') {
      if (open) setOpen(null);
      else if (state?.pending) h.discard();
    }
  });
  // The first hint goes after a while, or at the first touch of the creature.
  const dropHint = () => hint.classList.add('gone');
  setTimeout(dropHint, 9000);
  window.addEventListener('pointerdown', dropHint, { once: true });

  const setLock = (b: HTMLButtonElement, slot: HTMLElement, locked: boolean, what: string) => {
    slot.classList.toggle('locked', locked);
    b.innerHTML = locked ? ICONS.locked : ICONS.unlocked;
    b.title = locked ? `${what} kept: unlock` : `Keep the ${what.toLowerCase()} for the next creatures`;
    b.setAttribute('aria-pressed', String(locked));
  };

  return {
    /** Shows the interface for the first time (once the loading screen lifts). */
    reveal() {
      requestAnimationFrame(() => root.removeAttribute('data-intro'));
      wake();
    },
    update(s: UiState) {
      const key = (x: UiState) => `${x.seed}|${x.specimen}|${x.body}|${x.elements.join()}`;
      const changed = !state || key(state) !== key(s);
      state = s;
      document.body.classList.toggle('cm-dark', s.dark);
      const composed = !s.specimen && s.body;
      // (The title names the creature built; what waits to be applied shows in the dock only.)
      if (!s.pending) {
        name.textContent = s.specimen ? TYPE_NAMES[s.specimen] : composed ? compositionName(s.body!, s.elements) : '';
        meta.textContent = `${s.specimen ? 'From the film' : 'Specimen'} no. ${s.seed.toLocaleString('en-US')}  ·  ${paletteLabel(s.paletteName)}`;
      }
      applySlot.hidden = !s.pending;
      dock.classList.toggle('pending', s.pending);
      if (changed && !s.pending) {
        // The name comes in again for a new creature.
        title.classList.remove('fresh');
        void title.offsetWidth;
        title.classList.add('fresh');
      }
      bodySlot.hidden = elSlot.hidden = layoutPick.hidden = !composed;
      specSlot.hidden = !s.specimen;
      specValue.textContent = s.specimen ? TYPE_NAMES[s.specimen] : '';
      for (const o of specList.querySelectorAll<HTMLElement>('.cm-opt')) o.classList.toggle('current', o.dataset.value === s.specimen);
      if (composed) {
        bodyValue.textContent = BODIES[s.body!].label;
        const counts = BODIES[s.body!].count;
        countChip.hidden = !counts;
        if (counts) {
          // (A new body not built yet has no number drawn: shown as drawn, − + start mid-range.)
          countValue.textContent = s.count == null ? counts.many : `${s.count} ${s.count === 1 ? counts.one : counts.many}`;
          countChip.classList.toggle('any', !s.countAsked);
          countValue.title = s.countAsked ? `Back to a number drawn for each creature` : `Drawn for this creature: − + to choose`;
          less.disabled = s.count != null && s.count <= counts.min;
          more.disabled = s.count != null && s.count >= counts.max;
          less.title = `Fewer ${counts.many}`;
          more.title = `More ${counts.many}`;
        }
        trunkChip.hidden = !trunkFits(s.body!);
        trunkChip.classList.toggle('on', !!s.trunk);
        trunkX.hidden = !s.trunk;
        trunkBtn.textContent = s.trunk ? `${s.trunk} trunk` : '+ trunk';
        trunkBtn.title = s.trunk === 'hollow' ? 'A hollow bell, bare: click for a solid trunk, coated' : s.trunk ? 'A solid trunk, coated: click for a hollow bell' : 'A trunk rising from the body, a hollow bell';
        setLock(bodyLock, bodySlot, s.locked.body, 'Body');
        for (const o of bodyPop.querySelectorAll<HTMLElement>('.cm-opt')) o.classList.toggle('current', s.locked.body ? o.dataset.value === s.body : o.dataset.value === 'auto');
        chips.replaceChildren(
          ...s.elements.map((k, i) => {
            const chip = el('span', 'cm-chip');
            const r = s.sizes[k];
            const label = el('button', 'cm-chip-label', ELEMENTS[k].label);
            if (!isDefault(r)) label.append(el('span', 'cm-chip-size', r![0] === r![1] ? fmtSize(r![0]) : `${fmtSize(r![0])}–${(+r![1].toFixed(2)).toString()}`));
            label.title = `Size, or replace ${ELEMENTS[k].label}`;
            label.onclick = () => openElements(i);
            chip.append(label);
            if (s.elements.length > 1) {
              const x = el('button', 'cm-chip-x', ICONS.remove);
              x.title = `Take ${ELEMENTS[k].label} off`;
              x.onclick = () => h.setElements(s.elements.filter((_, j) => j !== i));
              chip.append(x);
            }
            return chip;
          }),
        );
        addBtn.hidden = s.elements.length >= MAX_ELEMENTS;
        if (open === elPop && replacing >= 0 && s.elements[replacing]) showSize(s.elements[replacing]);
        // The layout: what the creature has, marked when drawn; the ones that do not fit greyed.
        const single = s.elements.length < 2;
        layoutValue.textContent = single ? 'Whole body' : s.layout ? LAYOUTS[s.layout].label : 'Auto';
        layoutPick.classList.toggle('any', s.askedLayout === 'auto' && !single);
        layoutPick.disabled = single;
        layoutPick.title = single ? 'One kind of element covers the whole body: add another to share it out' : 'How the elements share the body';
        for (const o of layoutPop.querySelectorAll<HTMLButtonElement>('.cm-opt')) {
          const v = o.dataset.value as Layout | 'auto';
          o.classList.toggle('current', v === s.askedLayout);
          o.disabled = v !== 'auto' && !layoutFits(v, s.body!, s.elements);
          o.title = o.disabled ? `Does not suit a ${BODIES[s.body!].label.toLowerCase()} with ${s.elements.map((e) => ELEMENTS[e].label.toLowerCase()).join(', ')}` : '';
        }
        setLock(elLock, elSlot, s.locked.elements, 'Elements');
      }
      palBtn.replaceChildren(swatch(s.paletteName), el('span', '', s.askedPalette === 'auto' ? 'Matched' : paletteLabel(s.paletteName)));
      for (const o of palPop.querySelectorAll<HTMLElement>('.cm-opt')) o.classList.toggle('current', o.dataset.value === s.askedPalette);
    },
    /** Steps the palette (keyboard). */
    stepPalette(d: number) {
      if (!state) return;
      const list = ['auto', ...PALETTE_NAMES];
      h.setPalette(step(list, state.askedPalette, d));
    },
    /** Steps the body through the catalog (keyboard), and keeps it. */
    stepBody(d: number) {
      if (state?.body) h.setBody(step(BODY_KINDS, state.body, d));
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
