// The only state the panel owns: which page, which sheet, and unsaved drafts. Everything else is the snapshot.
import type { AreaConfig, RunId } from '../contract';

export type View = 'home' | 'settings';

/** One layer above the panel at most. Opening a sheet hides the action bar, so glass never sits on glass. */
export type Sheet =
  | { readonly kind: 'new' }
  | { readonly kind: 'area' }
  | { readonly kind: 'view' }
  | { readonly kind: 'email' }
  | { readonly kind: 'reviews' }
  | { readonly kind: 'import' }
  | { readonly kind: 'library' }
  | { readonly kind: 'export' }
  | { readonly kind: 'stop'; readonly runId: RunId }
  | { readonly kind: 'cleanup' }
  | { readonly kind: 'restore' }
  | { readonly kind: 'delete' }
  | { readonly kind: 'saved' }
  | { readonly kind: 'save-search'; readonly config: AreaConfig; readonly name: string }
  | { readonly kind: 'columns' };

export type SheetKind = Sheet['kind'];

export type UiState = { readonly view: View; readonly sheet: Sheet | null };
