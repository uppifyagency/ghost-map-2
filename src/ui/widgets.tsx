// Small pieces every page uses.
import { useLanguage } from './i18n';
import { formatFor } from './format';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { Icon, type IconName } from './icons';
import { truthFor, type Tally, type Truth } from './truth';

type ButtonKind = 'plain' | 'tinted' | 'glassy' | 'quiet' | 'danger' | 'danger-fill' | 'link' | 'row';

export function Button(props: {
  readonly label: string;
  readonly icon?: IconName;
  readonly kind?: ButtonKind;
  /** Shows only the icon. The label becomes the accessible name and the tooltip. */
  readonly iconOnly?: boolean;
  readonly class?: string;
  readonly disabled?: boolean;
  readonly busy?: boolean;
  readonly type?: 'button' | 'submit';
  readonly autofocus?: boolean;
  readonly onClick?: () => void;
  readonly id?: string;
  readonly describedBy?: string | undefined;
}) {
  const kind = props.kind ?? 'plain';
  const cls = ['btn', kind, props.iconOnly === true ? 'icon-only' : '', props.class ?? ''].filter(Boolean).join(' ');
  return (
    <button
      type={props.type ?? 'button'}
      class={cls}
      id={props.id}
      disabled={props.disabled === true || props.busy === true}
      aria-busy={props.busy === true ? 'true' : undefined}
      aria-label={props.iconOnly === true ? props.label : undefined}
      aria-describedby={props.describedBy}
      title={props.iconOnly === true ? props.label : undefined}
      data-autofocus={props.autofocus === true ? '' : undefined}
      onClick={props.onClick}
    >
      {props.busy === true ? <i class="spin" aria-hidden="true" key="busy" /> : props.icon !== undefined ? <Icon name={props.icon} key={props.icon} /> : null}
      {props.iconOnly === true ? null : (
        <span class="btn-label" key={props.label}>
          {props.label}
        </span>
      )}
    </button>
  );
}

/** A number that moves when it changes: a short rise, never a count-up that hides the real value. */
export function Num({ value, class: cls }: { readonly value: number; readonly class?: string }) {
  const language = useLanguage();
  const { count } = formatFor(language);
  const prev = useRef<number | null>(null);
  const bumped = useRef<{ value: number; dir: 'up' | 'down' } | null>(null);
  if (prev.current !== null && prev.current !== value) bumped.current = { value, dir: value > prev.current ? 'up' : 'down' };
  prev.current = value;
  const bump = bumped.current !== null && bumped.current.value === value ? ` bump-${bumped.current.dir}` : '';
  return (
    <span key={value} class={`n${bump}${cls === undefined ? '' : ` ${cls}`}`}>
      {count(value)}
    </span>
  );
}

export function Pill({ truth }: { readonly truth: Truth }) {
  const language = useLanguage();
  const { TRUTH_LOOK } = truthFor(language);
  const look = TRUTH_LOOK[truth.tag];
  return (
    <span class={`pill t-${look.tone}`} key={truth.tag}>
      {truth.tag === 'working' ? <i class="live-dot" aria-hidden="true" /> : null}
      {look.label}
    </span>
  );
}

/** Done, failed and in flight side by side. A failure never counts as progress. */
export function TallyBar({ tally, unit }: { readonly tally: Tally; readonly unit: string }) {
  const language = useLanguage();
  const { it, count } = formatFor(language);
  const pc = (x: number): string => `${tally.total > 0 ? (x / tally.total) * 100 : 0}%`;
  const text = it ? `${unit}: ${count(tally.done)} con esito positivo, ${count(tally.failed)} senza risultati, ${count(tally.leased)} in corso, ${count(tally.pending)} in attesa` : `${count(tally.done)} done, ${count(tally.failed)} gave nothing, ${count(tally.leased)} in progress, ${count(tally.pending)} waiting (${unit})`;
  return (
    <div class="stack" role="img" aria-label={text}>
      <span class="sd" style={{ width: pc(tally.done) }} />
      <span class="sf" style={{ width: pc(tally.failed) }} />
      <span class="sl" style={{ width: pc(tally.leased) }} />
    </div>
  );
}

export function Fact({ label, children }: { readonly label: string; readonly children: ComponentChildren }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The one layer above the panel. Glass, from the bottom. Focus starts on `[data-autofocus]` (Cancel for
 * destructive sheets) or the first control, stays inside, and Escape closes it.
 */
export function SheetShell(props: {
  readonly titleId: string;
  readonly title: string;
  readonly icon?: IconName;
  readonly danger?: boolean;
  readonly onClose: () => void;
  readonly children: ComponentChildren;
}) {
  // No lens on the sheet: with the CPU slowed 4x it cost frames while the sheet scrolled (frames.mjs, STUDY section 10).
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const first = el.querySelector<HTMLElement>('[data-autofocus]') ?? el.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus({ preventScroll: true });
  }, []);
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      props.onClose();
      return;
    }
    if (e.key !== 'Tab' || ref.current === null) return;
    const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = items[0];
    const last = items[items.length - 1];
    if (first === undefined || last === undefined) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  return (
    <>
      <div class="scrim" onClick={props.onClose} aria-hidden="true" />
      <section ref={ref} class="g-sheet glass" role="dialog" aria-modal="true" aria-labelledby={props.titleId} onKeyDown={onKeyDown}>
        <header class="sheet-head">
          {props.icon !== undefined ? <Icon name={props.icon} class={props.danger === true ? 'danger-ic' : 'head-ic'} /> : null}
          <h2 id={props.titleId}>{props.title}</h2>
        </header>
        <div class="sheet-body">{props.children}</div>
      </section>
    </>
  );
}

/** Saves export text as a file, the way a download link would. */
export function saveFile(file: { readonly fileName: string; readonly mime: string; readonly text: string }): void {
  const url = URL.createObjectURL(new Blob([file.text], { type: file.mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = file.fileName;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
