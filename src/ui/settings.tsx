// Settings: a draft that changes nothing until Save. Storage, backup and the destructive actions live here too.
import type { ComponentChildren } from 'preact';
import { MAPS_COUNTRIES, MAPS_LANGUAGES } from '../contract';
import { usePanel } from './context';
import { bytes, percent, plural } from './format';
import { SETTINGS_RULES, checkSettings, type SettingsDraft, type SettingsField } from './forms';
import { exportResultText } from './sheets';
import { Button, saveFile } from './widgets';

function NumberField(props: {
  readonly field: SettingsField;
  readonly label: string;
  readonly help: string;
  readonly unit: string;
  readonly draft: SettingsDraft;
  readonly error: string | undefined;
  readonly onChange: (d: SettingsDraft) => void;
}) {
  const r = SETTINGS_RULES[props.field];
  const id = `set-${props.field}`;
  const errId = `${id}-err`;
  return (
    <div class="field">
      <div class="field-text">
        <label for={id}>{props.label}</label>
        <p id={`${id}-help`}>{props.help}</p>
        {props.error === undefined ? null : (
          <p class="field-error" id={errId}>
            {props.error}
          </p>
        )}
      </div>
      <span class="num">
        <input
          id={id}
          type="number"
          inputMode="decimal"
          min={r.min}
          max={r.max}
          step={r.step}
          value={props.draft[props.field]}
          aria-invalid={props.error !== undefined}
          aria-describedby={props.error === undefined ? `${id}-help` : `${id}-help ${errId}`}
          onInput={(e) => props.onChange({ ...props.draft, [props.field]: e.currentTarget.value })}
        />
        <em>{props.unit}</em>
      </span>
    </div>
  );
}

/** One of a fixed list. The list is `table`'s keys, shown by their names, sorted by name. */
function PickField<K extends string>(props: {
  readonly id: string;
  readonly label: string;
  readonly help: string;
  readonly table: Readonly<Record<K, string>>;
  readonly value: K;
  readonly onPick: (k: K) => void;
}) {
  const listed = (k: string): k is K => Object.hasOwn(props.table, k);
  const options = Object.keys(props.table).filter(listed).sort((a, b) => props.table[a].localeCompare(props.table[b]));
  return (
    <div class="field">
      <div class="field-text">
        <label for={props.id}>{props.label}</label>
        <p id={`${props.id}-help`}>{props.help}</p>
      </div>
      <select
        id={props.id}
        class="pick"
        value={props.value}
        aria-describedby={`${props.id}-help`}
        onChange={(e) => {
          const picked = options.find((k) => k === e.currentTarget.value);
          if (picked !== undefined) props.onPick(picked);
        }}
      >
        {options.map((k) => (
          <option key={k} value={k}>
            {props.table[k]}
          </option>
        ))}
      </select>
    </div>
  );
}

function Group({ title, children, danger }: { readonly title: string; readonly children: ComponentChildren; readonly danger?: boolean }) {
  const id = `grp-${title.toLowerCase().replace(/\W+/g, '-')}`;
  return (
    <section class={danger === true ? 'group danger-zone' : 'group'} aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      {children}
    </section>
  );
}

export function SettingsPage({ draft, onChange }: { readonly draft: SettingsDraft; readonly onChange: (d: SettingsDraft) => void }) {
  const p = usePanel();
  const check = checkSettings(draft);
  const errors = check.ok ? {} : check.errors;
  const { usedBytes, quotaBytes } = p.snapshot.storage;
  const t = p.snapshot.totals;
  const empty = t.places === 0 && t.reviews === 0;
  const field = (f: SettingsField, label: string, help: string, unit: string) => (
    <NumberField field={f} label={label} help={help} unit={unit} draft={draft} error={errors[f]} onChange={onChange} />
  );
  return (
    <div class="settings">
      <p class="lede">Changes apply from the next job, after you press Save.</p>
      <Group title="Email search">
        {field('rpm', 'Requests per minute', 'Across all sites. 2 to 60.', '/min')}
        {field('sites', 'Sites at once', '1 to 5.', '')}
        {field('timeoutS', 'Give up on a page after', '5 to 120 seconds.', 's')}
      </Group>
      <Group title="Google Maps">
        {field('gapS', 'Pause between searches', 'Longer is gentler on Google. 1 to 10 seconds.', 's')}
        {field('mapsTabs', 'Maps tabs at once', '1 to 3.', '')}
        <PickField id="set-language" label="Language" help="Of the answers Maps gives." table={MAPS_LANGUAGES} value={draft.language} onPick={(language) => onChange({ ...draft, language })} />
        <PickField id="set-country" label="Country" help="Whose results Maps ranks first." table={MAPS_COUNTRIES} value={draft.country} onPick={(country) => onChange({ ...draft, country })} />
      </Group>
      <Group title="Reviews">
        {field('perPlace', 'Reviews per business', 'Newest first. 1 to 500.', '')}
        <div class="field">
          <div class="field-text">
            <label id="set-names-label">Save reviewer names</label>
            <p id="set-names-help">Off by default: names are personal data of other people.</p>
          </div>
          <button
            type="button"
            role="switch"
            class="switch"
            aria-checked={draft.names}
            aria-labelledby="set-names-label"
            aria-describedby="set-names-help"
            onClick={() => onChange({ ...draft, names: !draft.names })}
          >
            <span />
          </button>
        </div>
      </Group>
      <Group title="Storage">
        <div class="field">
          <div class="field-text">
            <span class="label">{bytes(usedBytes)} used</span>
            <p>
              {plural(t.places, 'place')}, {plural(t.reviews, 'review')}. The browser allows up to {bytes(quotaBytes)}.
            </p>
          </div>
        </div>
        <div
          class="bar"
          role="progressbar"
          aria-label="Storage used"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent(usedBytes, quotaBytes)}
          aria-valuetext={`${bytes(usedBytes)} of ${bytes(quotaBytes)}`}
        >
          <span style={{ width: `${Math.max(1, percent(usedBytes, quotaBytes))}%` }} />
        </div>
        <div class="row-btns">
          <Button
            label="Back up"
            icon="download"
            disabled={empty}
            busy={p.pending === 'backup'}
            onClick={() =>
              void p.send({ type: 'export', format: 'backup-jsonl' }, 'backup').then((r) => {
                if (!r.ok) return;
                saveFile(r.value);
                p.notify({ text: exportResultText(r.value), tone: 'ok' });
              })
            }
          />
          <Button label="Restore" icon="upload" onClick={() => p.open({ kind: 'restore' })} />
          <Button label="Clean up" icon="broom" disabled={empty} onClick={() => p.open({ kind: 'cleanup' })} />
        </div>
      </Group>
      <Group title="Start over" danger>
        <p class="muted">{empty ? 'There is nothing to delete yet.' : 'Removes every place, email and review from this browser.'}</p>
        <div class="row-btns">
          <Button label="Delete everything" icon="trash" kind="danger" disabled={empty} onClick={() => p.open({ kind: 'delete' })} />
        </div>
      </Group>
    </div>
  );
}
