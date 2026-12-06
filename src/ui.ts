import { ARCHETYPES, type Archetype } from './creature';
import { PALETTE_NAMES, paletteSwatch } from './palettes';
import './ui.css';

/**
 * The interface: the specimen's name top left, a small dock at the bottom (type, palette, new
 * creature) and three icons bottom right (still, advanced settings, help). Everything fades out
 * when the pointer rests, and comes back when it moves. The lil-gui panel (gui.ts) stays for the
 * advanced settings, hidden until asked for.
 */

export const TYPE_NAMES: Record<Archetype, string> = {
  anemone: 'Anémone',
  straws: 'Pailles',
  helix: 'Hélice',
  pompom: 'Pompon',
  dendrite: 'Dendrite',
  medusa: 'Méduse',
  urchin: 'Oursin',
  chenille: 'Chenille',
  arche: 'Arche',
  volants: 'Volants',
  ecailles: 'Écailles',
  trompe: 'Trompe',
};

const PALETTE_LABELS: Record<string, string> = { peche: 'Pêche' };
export const paletteLabel = (name: string) => PALETTE_LABELS[name] ?? name.charAt(0).toUpperCase() + name.slice(1);

export interface UiHooks {
  /** The type asked for ('auto' = any). */
  setType(type: Archetype | 'auto'): void;
  /** The palette asked for ('auto' = the creature's own). */
  setPalette(name: string): void;
  newCreature(): void;
  exportPNG(): void;
  toggleSettings(): boolean;
}

export interface UiState {
  seed: number;
  archetype: Archetype;
  paletteName: string;
  /** What was asked for, as opposed to what the seed gave. */
  askedType: Archetype | 'auto';
  askedPalette: string;
  dark: boolean;
}

const ICONS = {
  prev: '<svg viewBox="0 0 16 16"><path d="M10 3.5 5.5 8l4.5 4.5"/></svg>',
  next: '<svg viewBox="0 0 16 16"><path d="M6 3.5 10.5 8 6 12.5"/></svg>',
  renew: '<svg viewBox="0 0 16 16"><path d="M13 8a5 5 0 1 1-1.5-3.6"/><path d="M11.8 1.8v2.8H9"/></svg>',
  still: '<svg viewBox="0 0 16 16"><rect x="2" y="4" width="12" height="9" rx="1.5"/><circle cx="8" cy="8.5" r="2.3"/><path d="M5.5 4 6.5 2.5h3L10.5 4"/></svg>',
  settings: '<svg viewBox="0 0 16 16"><path d="M2.5 4.5h5M10.5 4.5h3M2.5 11.5h2M7.5 11.5h6"/><circle cx="9" cy="4.5" r="1.5"/><circle cx="6" cy="11.5" r="1.5"/></svg>',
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
  dock.setAttribute('aria-label', 'Créature');
  const prev = el('button', 'cm-btn cm-icon', ICONS.prev);
  prev.title = 'Type précédent (←)';
  const typeBtn = el('button', 'cm-btn cm-type');
  typeBtn.title = 'Choisir le type';
  const next = el('button', 'cm-btn cm-icon', ICONS.next);
  next.title = 'Type suivant (→)';
  const palBtn = el('button', 'cm-btn cm-pal');
  palBtn.title = 'Choisir la palette (↑ ↓)';
  const renew = el('button', 'cm-btn cm-renew', `${ICONS.renew}<span>Nouvelle</span>`);
  renew.title = 'Nouvelle créature (espace)';
  const sep = () => el('span', 'cm-sep');
  dock.append(prev, typeBtn, next, sep(), palBtn, sep(), renew);

  // Popovers, above the dock.
  const typePop = el('div', 'cm-pop cm-pop-types');
  const anyType = el('button', 'cm-opt cm-opt-any', 'Au hasard');
  anyType.dataset.value = 'auto';
  typePop.append(anyType);
  for (const t of ARCHETYPES) {
    const b = el('button', 'cm-opt', TYPE_NAMES[t]);
    b.dataset.value = t;
    typePop.append(b);
  }
  const palPop = el('div', 'cm-pop cm-pop-pals');
  const anyPal = el('button', 'cm-opt cm-opt-any', '<span class="swatch swatch-auto"></span><span>Assortie</span>');
  anyPal.dataset.value = 'auto';
  anyPal.title = 'La palette propre à chaque créature';
  palPop.append(anyPal);
  for (const p of PALETTE_NAMES) {
    const b = el('button', 'cm-opt');
    b.dataset.value = p;
    b.append(swatch(p), el('span', '', paletteLabel(p)));
    palPop.append(b);
  }
  dock.append(typePop, palPop);

  // ----- corner tools ---------------------------------------------------------------------
  const tools = el('div', 'cm-tools');
  const still = el('button', 'cm-btn cm-icon', ICONS.still);
  still.title = 'Enregistrer une image';
  const settings = el('button', 'cm-btn cm-icon', ICONS.settings);
  settings.title = 'Réglages avancés';
  const help = el('button', 'cm-btn cm-icon', ICONS.help);
  help.title = 'Aide';
  tools.append(still, settings, help);

  const helpCard = el(
    'div',
    'cm-help',
    `<h2>Creature Machine</h2>
     <p>Des spécimens imaginaires, générés et animés en temps réel : chaque graine donne une créature unique.</p>
     <dl>
       <dt>Survol</dt><dd>caresser le pelage</dd>
       <dt>Clic</dt><dd>mise au point et onde</dd>
       <dt>Glisser · molette</dt><dd>tourner · approcher</dd>
       <dt>Espace</dt><dd>nouvelle créature</dd>
       <dt>← →</dt><dd>type</dd>
       <dt>↑ ↓</dt><dd>palette</dd>
       <dt>H</dt><dd>masquer l’interface</dd>
     </dl>`,
  );

  const hint = el('div', 'cm-hint', 'Survolez pour caresser le pelage · cliquez pour faire la mise au point');

  // Covers the frame while a creature is built (the page stalls for a moment).
  const veil = el('div', 'cm-veil');
  // What shows on it when the build takes a while: the loading screen's thread, run by the
  // compositor alone (transform and opacity), so it keeps moving while the page is stalled.
  const growing = el('div', 'cm-growing');
  growing.setAttribute('role', 'status');
  growing.append(el('div', 'cm-thread'), el('div', 'cm-growing-label', 'Croissance du spécimen…'));
  veil.append(growing);
  root.append(title, dock, tools, helpCard, hint);
  document.body.append(veil, root);

  // ----- behaviour ------------------------------------------------------------------------
  let state: UiState | null = null;
  let open: HTMLElement | null = null;
  const setOpen = (pop: HTMLElement | null) => {
    // (After an idle spell, a closed popover lets the interface fade again.)
    if (!pop) setTimeout(() => wake());
    open?.classList.remove('open');
    open = pop === open ? null : pop;
    open?.classList.add('open');
    typeBtn.classList.toggle('active', open === typePop);
    palBtn.classList.toggle('active', open === palPop);
    helpCard.classList.toggle('open', open === helpCard);
    help.classList.toggle('active', open === helpCard);
  };
  const step = (list: readonly string[], current: string, d: number) => list[(list.indexOf(current) + d + list.length) % list.length];

  typeBtn.onclick = () => setOpen(typePop);
  palBtn.onclick = () => setOpen(palPop);
  help.onclick = () => setOpen(helpCard);
  prev.onclick = () => state && h.setType(step(ARCHETYPES, state.archetype, -1) as Archetype);
  next.onclick = () => state && h.setType(step(ARCHETYPES, state.archetype, 1) as Archetype);
  renew.onclick = () => h.newCreature();
  still.onclick = () => h.exportPNG();
  settings.onclick = () => settings.classList.toggle('active', h.toggleSettings());
  typePop.onclick = (e) => {
    const v = (e.target as HTMLElement).closest<HTMLElement>('.cm-opt')?.dataset.value;
    if (!v) return;
    setOpen(null);
    h.setType(v as Archetype | 'auto');
  };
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
  window.addEventListener('keydown', wake);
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
      const changed = !state || state.seed !== s.seed || state.archetype !== s.archetype;
      state = s;
      document.body.classList.toggle('cm-dark', s.dark);
      name.textContent = TYPE_NAMES[s.archetype];
      meta.textContent = `Spécimen n° ${s.seed.toLocaleString('fr-FR')}  ·  ${paletteLabel(s.paletteName)}`;
      if (changed) {
        // The name comes in again for a new creature.
        title.classList.remove('fresh');
        void title.offsetWidth;
        title.classList.add('fresh');
      }
      typeBtn.textContent = s.askedType === 'auto' ? `${TYPE_NAMES[s.archetype]}` : TYPE_NAMES[s.askedType];
      typeBtn.classList.toggle('any', s.askedType === 'auto');
      palBtn.replaceChildren(swatch(s.paletteName), el('span', '', s.askedPalette === 'auto' ? 'Assortie' : paletteLabel(s.paletteName)));
      for (const o of typePop.querySelectorAll<HTMLElement>('.cm-opt')) o.classList.toggle('current', o.dataset.value === s.askedType);
      for (const o of palPop.querySelectorAll<HTMLElement>('.cm-opt')) o.classList.toggle('current', o.dataset.value === s.askedPalette);
    },
    /** Steps the palette (keyboard). */
    stepPalette(d: number) {
      if (!state) return;
      const list = ['auto', ...PALETTE_NAMES];
      h.setPalette(step(list, state.askedPalette, d));
    },
    stepType(d: number) {
      if (state) h.setType(step(ARCHETYPES, state.archetype, d) as Archetype);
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
