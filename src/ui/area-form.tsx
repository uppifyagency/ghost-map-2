// The area search form, used inline on the first run and in the "Search an area" sheet.
import { useLanguage, errorText } from './i18n';
import { formatFor } from './format';
import { Icon } from './icons';
import { checkArea, parseKeywords, type AreaDraft } from './forms';

export type AreaForm = { readonly draft: AreaDraft; readonly tried: boolean; readonly error: string | null };

export function AreaFields({ form, onChange, onSubmit }: { readonly form: AreaForm; readonly onChange: (f: AreaForm) => void; readonly onSubmit: () => void }) {
  const language = useLanguage();
  const { tr, it, count } = formatFor(language);
  const check = checkArea(form.draft);
  const set = (patch: Partial<AreaDraft>): void => onChange({ ...form, draft: { ...form.draft, ...patch }, error: null });
  const showErrors = form.tried && check.errors.length > 0;
  return (
    <form
      class="area-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <label for="area-where">{tr('Where')}</label>
      <div class="input-ic">
        <Icon name="pin" />
        <input
          id="area-where"
          class="text"
          value={form.draft.where}
          placeholder={tr('A town or city, e.g. Modena')}
          autocomplete="off"
          spellcheck={false}
          onInput={(e) => set({ where: e.currentTarget.value })}
        />
      </div>
      <label for="area-radius">{tr('Radius')}</label>
      <div class="input-unit">
        <input
          id="area-radius"
          class="text"
          type="number"
          inputMode="decimal"
          min={1}
          max={200}
          step={1}
          value={form.draft.radiusKm}
          aria-describedby="area-radius-help"
          onInput={(e) => set({ radiusKm: e.currentTarget.value })}
        />
        <span aria-hidden="true">km</span>
      </div>
      <p id="area-radius-help" class="help">
        {tr('Only places inside the circle are kept in exports. To cover a whole town, use a larger radius.')}
      </p>
      <label for="area-keywords">{tr('What to search, one per line')}</label>
      <textarea
        id="area-keywords"
        class="text"
        rows={3}
        value={form.draft.keywords}
        placeholder={it ? 'idraulico\nelettricista' : 'plumber\nelectrician'}
        onInput={(e) => set({ keywords: e.currentTarget.value })}
      />
      <p class="estimate" aria-live="polite">
        <Icon name="hex" />
        {check.plan === null ? (
          <span>{parseKeywords(form.draft.keywords).length === 0 ? tr('Add at least one keyword to see the plan.') : tr('Enter a radius in km to see the plan.')}</span>
        ) : (
          <span>
            <b>{count(check.plan.cells)}</b> {it ? check.plan.cells === 1 ? 'cella' : 'celle' : 'cells'} × <b>{count(check.plan.keywords)}</b> {check.plan.keywords === 1 ? tr('keyword') : tr('keywords')} ={' '}
            <b>{count(check.plan.searches)}</b> {it ? `${check.plan.searches === 1 ? 'ricerca' : 'ricerche'}. È una stima. Le celle affollate vengono suddivise ed esplorate di nuovo.` : 'searches. An estimate: a busy cell is split and searched again.'}
          </span>
        )}
      </p>
      {showErrors || form.error !== null ? (
        <ul class="errors" role="alert">
          {(form.error !== null ? [form.error] : check.errors).map((e) => (
            <li key={e}>
              <Icon name="alert" />
              {errorText(e, language)}
            </li>
          ))}
        </ul>
      ) : null}
      <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
    </form>
  );
}
