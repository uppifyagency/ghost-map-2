// Settings: a draft that changes nothing until Save. Storage, backup and the destructive actions live here too.
import { useLanguage, errorText } from './i18n';
import { formatFor } from './format';
import type { ComponentChildren } from 'preact';
import { MAPS_COUNTRIES, MAPS_LANGUAGES, type AutoBackup, type AutoBackupEvery } from '../contract';
import { usePanel } from './context';
import { SETTINGS_RULES, checkSettings, type SettingsDraft, type SettingsField } from './forms';
import { exportFeedback } from './sheets';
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
  const language = useLanguage();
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
            {errorText(props.error, language)}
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
  const language = useLanguage();
  const listed = (k: string): k is K => Object.hasOwn(props.table, k);
  const display = props.id === 'set-language' ? new Intl.DisplayNames(language, { type: 'language' })
    : props.id === 'set-country' ? new Intl.DisplayNames(language, { type: 'region' }) : null;
  const name = (k: K): string => {
    if (language === 'en' || !display) return props.table[k];
    const code = props.id === 'set-country' ? k.toUpperCase()
      : k === 'en' ? 'en-US' : k === 'fr' ? 'fr-FR' : k === 'es' ? 'es-ES' : k;
    return display.of(code) ?? props.table[k];
  };
  const options = Object.keys(props.table).filter(listed).sort((a, b) => name(a).localeCompare(name(b), language));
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
          <option lang={props.id === 'set-ui-language' ? k : undefined} key={k} value={k}>
            {name(k)}
          </option>
        ))}
      </select>
    </div>
  );
}

const AUTO_OFF: AutoBackup = { every: 'off', lastAt: null, failedAt: null };

/** Applies at once, like the other storage actions: it is not part of the settings draft. */
function AutoBackupField() {
  const language = useLanguage();
  const { tr, it, date } = formatFor(language);
  const p = usePanel();
  const auto = p.snapshot.autoBackup ?? AUTO_OFF;
  const choices: readonly (readonly [AutoBackupEvery, string])[] = [['off', tr('Off')], ['daily', tr('Every day')], ['weekly', tr('Every week')]];
  const last = auto.lastAt === null ? tr('No automatic backup yet.') : it ? `Ultimo backup automatico: ${date(auto.lastAt)}.` : `Last automatic backup: ${date(auto.lastAt)}.`;
  return (
    <div class="field">
      <div class="field-text">
        <label for="set-auto-backup">{tr('Automatic backup')}</label>
        <p id="set-auto-backup-help">{tr('Saved to your downloads like Back up, while this panel is open and only when something changed. Applies at once.')}</p>
        <p id="set-auto-backup-last">{last}</p>
        {auto.failedAt === null ? null : (
          <p class="field-error" role="alert">
            {it ? `Il backup automatico del ${date(auto.failedAt)} non è stato salvato. Il pannello riprova finché resta aperto.` : `The automatic backup of ${date(auto.failedAt)} was not saved. The panel tries again while it is open.`}
          </p>
        )}
      </div>
      <select
        id="set-auto-backup"
        class="pick"
        value={auto.every}
        disabled={p.pending === 'auto-backup'}
        aria-describedby="set-auto-backup-help set-auto-backup-last"
        onChange={(e) => {
          const picked = choices.find(([k]) => k === e.currentTarget.value);
          if (picked !== undefined) void p.send({ type: 'auto-backup', every: picked[0] }, 'auto-backup');
        }}
      >
        {choices.map(([k, name]) => (
          <option key={k} value={k}>
            {name}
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
  const language = useLanguage();
  const { tr, it, percent, plural, bytes } = formatFor(language);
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
      <p class="lede">{tr('Changes apply from the next job, after you press Save.')}</p>
      <Group title={tr('Interface')}>
        <PickField id="set-ui-language" label={tr('Interface language')} help={tr('Only the panel. Maps has its own language below.')}
          table={{ en: 'English', it: 'Italiano' }} value={draft.uiLanguage} onPick={(uiLanguage) => onChange({ ...draft, uiLanguage })} />
      </Group>
      <Group title={tr('Email search')}>
        {field('rpm', tr('Requests per minute'), tr('For each site. 2 to 60.'), '/min')}
        {field('sites', tr('Sites at once'), tr('1 to 5.'), '')}
        {field('timeoutS', tr('Give up on a page after'), tr('5 to 120 seconds.'), 's')}
      </Group>
      <Group title="Google Maps">
        {field('gapS', tr('Pause between searches'), tr('Longer is gentler on Google. 1 to 10 seconds.'), 's')}
        {field('mapsTabs', tr('Maps tabs at once'), tr('1 to 3.'), '')}
        <PickField id="set-language" label={tr('Language')} help={tr('Of the answers Maps gives.')} table={MAPS_LANGUAGES} value={draft.language} onPick={(language) => onChange({ ...draft, language })} />
        <PickField id="set-country" label={tr('Country')} help={tr('Whose results Maps ranks first.')} table={MAPS_COUNTRIES} value={draft.country} onPick={(country) => onChange({ ...draft, country })} />
      </Group>
      <Group title={tr('Reviews')}>
        {field('perPlace', tr('Reviews per business'), tr('Newest first. 1 to 500.'), '')}
        <div class="field">
          <div class="field-text">
            <label id="set-names-label">{tr('Save reviewer names')}</label>
            <p id="set-names-help">{tr('Off by default: names are personal data of other people.')}</p>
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
      <Group title={tr('Storage')}>
        <div class="field">
          <div class="field-text">
            <span class="label">{bytes(usedBytes)} {it ? 'utilizzati' : 'used'}</span>
            <p>
              {plural(t.places, 'place')}, {plural(t.reviews, 'review')}. {it ? 'Limite del browser:' : 'The browser allows up to'} {bytes(quotaBytes)}.
            </p>
          </div>
        </div>
        <div
          class="bar"
          role="progressbar"
          aria-label={tr('Storage used')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent(usedBytes, quotaBytes)}
          aria-valuetext={`${bytes(usedBytes)} ${it ? 'su' : 'of'} ${bytes(quotaBytes)}`}
        >
          <span style={{ width: `${Math.max(1, percent(usedBytes, quotaBytes))}%` }} />
        </div>
        <div class="row-btns">
          <Button
            label={tr('Back up')}
            icon="download"
            disabled={empty}
            busy={p.pending === 'backup'}
            onClick={() =>
              void p.exportFile('backup-jsonl', undefined, 'backup').then((r) => {
                if (!r.ok) return;
                saveFile(r.value);
                p.notify({ text: exportFeedback(r.value), tone: 'ok' });
              })
            }
          />
          <Button label={tr('Restore')} icon="upload" onClick={() => p.open({ kind: 'restore' })} />
          <Button label={tr('Clean up')} icon="broom" disabled={empty} onClick={() => p.open({ kind: 'cleanup' })} />
        </div>
        <AutoBackupField />
      </Group>
      <Group title={tr('Start over')} danger>
        <p class="muted">{empty ? tr('There is nothing to delete yet.') : tr('Removes every place, email and review, and every status, note and tag you wrote, from this browser.')}</p>
        <div class="row-btns">
          <Button label={tr('Delete everything')} icon="trash" kind="danger" disabled={empty} onClick={() => p.open({ kind: 'delete' })} />
        </div>
      </Group>
    </div>
  );
}
