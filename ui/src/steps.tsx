import { Fragment } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { api, type AllowedConnector, type DiagnoseResult } from './api';
import { problems, type OptionsForm } from './options';
import { has, t } from './i18n';

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Pick one of the connectors an admin allowed, and optionally test it. */
export function SourceStep({ connectors, connectorId, onPick, disabled = false }: {
  connectors: AllowedConnector[];
  connectorId: string | null;
  onPick: (id: string) => void;
  /** The page locks the choice while a start call is out or a confirm step is open. */
  disabled?: boolean;
}) {
  const [diag, setDiag] = useState<DiagnoseResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { setDiag(null); setError(null); }, [connectorId]);

  async function check(id: string) {
    setRunning(true);
    setDiag(null);
    setError(null);
    try {
      setDiag(await api.diagnose(id));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setRunning(false);
    }
  }

  if (connectors.length === 0) {
    return (
      <section class="cs-section">
        <h2>{t('source.heading')}</h2>
        <p class="cs-empty" data-testid="source-none">{t('source.none')}</p>
      </section>
    );
  }

  const failed = diag?.steps.find((s) => s.status === 'fail');
  const stepName = (id: string) => (has(`diag.${id}`) ? t(`diag.${id}`) : id);

  return (
    <section class="cs-section">
      <h2>{t('source.heading')}</h2>
      <p class="cs-help">{t('source.help')}</p>
      <div class="cs-choices" role="radiogroup" aria-label={t('source.heading')}>
        {connectors.map((c) => (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={c.id === connectorId}
            class={`cs-choice${c.id === connectorId ? ' cs-choice-on' : ''}`}
            data-testid={`connector-${c.id}`}
            disabled={disabled}
            onClick={() => { if (!disabled) onPick(c.id); }}
          >
            <span class="cs-choice-name">{c.name}</span>
            {c.type ? <span class="cs-muted">{c.type}</span> : null}
          </button>
        ))}
      </div>

      {connectorId ? (
        <div class="cs-block">
          <button type="button" class="cs-btn cs-btn-plain" data-testid="diag-run" disabled={running} onClick={() => { void check(connectorId); }}>
            {running ? t('source.checking') : t('source.check')}
          </button>
          {error ? <p class="cs-error" data-testid="diag-error">{t('source.checkError', { error })}</p> : null}
          {diag ? (
            <>
              <ul class="cs-rows">
                {diag.steps.map((s) => (
                  <li key={s.id} data-testid={`diag-step-${s.id}`} data-status={s.status}>
                    <span class={`cs-dot cs-dot-${s.status}`} aria-hidden="true" />
                    <span class="cs-row-main">
                      <span class="cs-row-title">{stepName(s.id)}</span>
                      {s.detail ? <span class="cs-muted cs-wrap">{s.detail}</span> : null}
                    </span>
                    <span class="cs-muted">{t(`status.${s.status}`)}</span>
                  </li>
                ))}
              </ul>
              <p class={failed ? 'cs-error' : 'cs-ok'} data-testid="diag-summary">
                {failed ? t('source.checkFailed', { step: stepName(failed.id) }) : t('source.checkPassed')}
              </p>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

const FIELDS: Array<{ key: keyof OptionsForm; help: string }> = [
  { key: 'dataDb', help: 'options.dataDbHelp' },
  { key: 'globalDb', help: 'options.globalDbHelp' },
  { key: 'dictDb', help: 'options.dictDbHelp' },
];

/** The three database names. Each is plain text, empty by default. There is no free SQL. It is
 *  read-only while a copy is under way. */
export function OptionsStep({ form, onChange, heading, readOnly = false, idPrefix = 'opt' }: {
  form: OptionsForm;
  onChange: (next: OptionsForm) => void;
  heading: string;
  readOnly?: boolean;
  idPrefix?: string;
}) {
  const wrong = readOnly ? {} : problems(form);
  return (
    <section class="cs-section">
      <h2>{heading}</h2>
      <div class="cs-form">
        {FIELDS.map((f) => {
          const problem = wrong[f.key];
          return (
            <Fragment key={f.key}>
              <label for={`${idPrefix}-${f.key}`}>{t(`options.${f.key}`)}</label>
              <div class="cs-field">
                <input
                  id={`${idPrefix}-${f.key}`}
                  class="cs-input"
                  type="text"
                  value={form[f.key]}
                  data-testid={`opt-${f.key}`}
                  aria-invalid={problem !== undefined}
                  readOnly={readOnly}
                  autocomplete="off"
                  spellcheck={false}
                  onInput={(e) => { if (!readOnly) onChange({ ...form, [f.key]: (e.currentTarget as HTMLInputElement).value }); }}
                />
                {problem ? <span class="cs-problem" data-testid={`problem-${f.key}`}>{t(problem)}</span> : null}
                <span class="cs-muted">{t(f.help)}</span>
              </div>
            </Fragment>
          );
        })}
      </div>
    </section>
  );
}
