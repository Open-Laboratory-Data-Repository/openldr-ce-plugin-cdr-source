import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Combobox } from '@/components/ui/combobox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { StripedEmpty } from '@/components/ui/striped-empty';
import { cn } from '@/lib/cn';
import { api, type AllowedConnector, type DiagnoseResult } from './api';
import { fieldsOf, KIND_NAMES, KINDS, problems, switchesOf, withRole, type AddRules, type CopyRole, type OptionsField, type OptionsForm, type SwitchField } from './options';
import { has, t } from './i18n';
import { Dot, FieldCell, FieldLabel, FormGrid, Help, Note, Problem } from './parts';

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The connection check of the picked connector. The page menu starts it; the Copy tab draws it. */
export function useDiagnose(connectorId: string | null) {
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
  return { diag, running, error, check };
}

/** The connector, as one form row: a searchable choice, so forty connectors still cost one row. */
export function ConnectorRow({ connectors, connectorId, onPick, disabled = false, noneFree }: {
  connectors: AllowedConnector[];
  /** Set when no connector is free to add. The list is then not drawn: this sentence is, in its place. */
  noneFree?: string;
  connectorId: string | null;
  onPick: (id: string) => void;
  /** The page locks the choice while a start call is out or a confirm step is open. */
  disabled?: boolean;
}) {
  if (noneFree) {
    return (
      <>
        <FieldLabel htmlFor="copy-connector">{t('source.label')}</FieldLabel>
        <FieldCell><p id="copy-connector" className="m-0 flex min-h-9 items-center text-sm text-muted-foreground [overflow-wrap:anywhere]" data-testid="copy-no-free">{noneFree}</p></FieldCell>
      </>
    );
  }
  return (
    <>
      <FieldLabel htmlFor="copy-connector">{t('source.label')}</FieldLabel>
      <FieldCell>
        <div id="copy-connector" className="min-w-0">
          <Combobox
            testId="copy-connector"
            options={connectors.map((c) => ({ value: c.id, label: c.name, hint: c.type ?? undefined }))}
            value={connectorId}
            onChange={(id) => { if (!disabled) onPick(id); }}
            placeholder={t('source.pick')}
            searchPlaceholder={t('source.search')}
            disabled={disabled}
          />
        </div>
        <Help>{t('source.help')}</Help>
      </FieldCell>
    </>
  );
}

/** No connector is allowed yet: what to do about it. */
export function NoConnector() {
  return (
    <div data-testid="source-none" className="flex min-h-[16rem] flex-1">
      <StripedEmpty className="min-h-[16rem] flex-1 p-4 text-center">{t('source.none')}</StripedEmpty>
    </div>
  );
}

/** The result of a connection check, step by step. */
export function DiagnoseView({ diag, running, error }: { diag: DiagnoseResult | null; running: boolean; error: string | null }) {
  const failed = diag?.steps.find((s) => s.status === 'fail');
  const stepName = (id: string) => (has(`diag.${id}`) ? t(`diag.${id}`) : id);
  return (
    <div className="flex flex-col gap-2 empty:hidden">
      {running ? <Note tone="muted" role="status" testId="diag-running">{t('source.checking')}</Note> : null}
      {error ? <Note tone="error" testId="diag-error">{t('source.checkError', { error })}</Note> : null}
      {diag ? (
        <>
          <ul className="m-0 grid list-none grid-cols-1 gap-x-6 gap-y-1 p-0 sm:grid-cols-2 lg:grid-cols-3">
            {diag.steps.map((s) => (
              <li key={s.id} className="flex items-start gap-2 text-sm" data-testid={`diag-step-${s.id}`} data-status={s.status}>
                <Dot tone={s.status} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-medium">{stepName(s.id)}</span>
                  {s.detail ? <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{s.detail}</span> : null}
                </span>
                <span className="text-xs text-muted-foreground">{t(`status.${s.status}`)}</span>
              </li>
            ))}
          </ul>
          <Note tone={failed ? 'error' : 'ok'} testId="diag-summary">
            {failed ? t('source.checkFailed', { step: stepName(failed.id) }) : t('source.checkPassed')}
          </Note>
        </>
      ) : null}
    </div>
  );
}

const HELP: Record<OptionsField | SwitchField, string> = {
  database: 'options.databaseHelp',
  hasPatients: 'options.hasPatientsHelp',
  hasAst: 'options.hasAstHelp',
  dataDb: 'options.dataDbHelp',
  globalDb: 'options.globalDbHelp',
  dictDb: 'options.dictDbHelp',
  v1Db: 'options.v1DbHelp',
  requestIdPrefix: 'options.requestIdPrefixHelp',
};
/** The database the plugin reads for an OpenLDR v1 source when none is named (`src/options.rs`). */
const OPENLDR_V1_DEFAULT_DB = 'OpenLDRData';
const ROLE_NAMES: Record<CopyRole, string> = { source: 'options.role.source', reference: 'options.role.reference' };

/** The role, then the kind, then that role's fields: three database names for a source, the
 *  reference database and the request id prefix for the reference, the database name and two
 *  switches for an OpenLDR v1 source. Each is plain text or a switch. There is no free SQL. It is read-only while a reading is under way. `lead` is drawn as the first rows
 *  of the grid. `rules`, given for a new one, turn off the choices this site forbids, and a line
 *  under each says why. */
export function OptionsStep({ form, onChange, readOnly = false, idPrefix = 'opt', lead, fields = true, className, rules }: {
  className?: string;
  form: OptionsForm;
  /** False until a connector is picked: only `lead` is drawn. */
  fields?: boolean;
  onChange: (next: OptionsForm) => void;
  readOnly?: boolean;
  idPrefix?: string;
  lead?: ReactNode;
  rules?: AddRules;
}) {
  const wrong = readOnly ? {} : problems(form);
  const roleOff = (r: CopyRole) => r === 'reference' && rules?.reference != null;
  const kindOff = (k: string) => form.role === 'source' && k === 'openldr-v1' && rules?.v1Source != null;
  const kindWhy = form.role === 'source' && rules ? rules.v1Source : null;
  return (
    <FormGrid testId="copy-form" className={className}>
      {lead}
      {fields ? (<>
      <FieldLabel htmlFor={`${idPrefix}-role`}>{t('options.role')}</FieldLabel>
      <FieldCell>
        {/* A select has no read-only state, so a locked form disables it. */}
        <Select
          value={form.role}
          disabled={readOnly}
          onValueChange={(v) => { if (!readOnly && (v === 'source' || v === 'reference') && !roleOff(v)) onChange(withRole(form, v)); }}
        >
          <SelectTrigger id={`${idPrefix}-role`} data-testid="opt-role" data-value={form.role} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(['source', 'reference'] as const).map((r) => <SelectItem key={r} value={r} data-value={r} disabled={roleOff(r)}>{t(ROLE_NAMES[r])}</SelectItem>)}
          </SelectContent>
        </Select>
        {rules?.reference ? <Help><span data-testid="opt-role-why">{t(rules.reference)}</span></Help> : null}
      </FieldCell>
      <FieldLabel htmlFor={`${idPrefix}-kind`}>{t('options.kind')}</FieldLabel>
      <FieldCell>
        <Select
          value={form.kind}
          disabled={readOnly}
          onValueChange={(v) => { if (!readOnly && KINDS[form.role].includes(v as never) && !kindOff(v)) onChange({ ...form, kind: v as OptionsForm['kind'] }); }}
        >
          <SelectTrigger id={`${idPrefix}-kind`} data-testid="opt-kind" data-value={form.kind} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {KINDS[form.role].map((k) => <SelectItem key={k} value={k} data-value={k} disabled={kindOff(k)}>{t(KIND_NAMES[k])}</SelectItem>)}
          </SelectContent>
        </Select>
        {kindWhy ? <Help><span data-testid="opt-kind-why">{t(kindWhy)}</span></Help> : null}
      </FieldCell>
      {fieldsOf(form.role, form.kind).map((key) => {
        const problem = wrong[key];
        return (
          <Fragment key={key}>
            <FieldLabel htmlFor={`${idPrefix}-${key}`}>{t(`options.${key}`)}</FieldLabel>
            <FieldCell>
              <Input
                id={`${idPrefix}-${key}`}
                type="text"
                value={form[key]}
                data-testid={`opt-${key}`}
                aria-invalid={problem !== undefined}
                readOnly={readOnly}
                autoComplete="off"
                spellCheck={false}
                placeholder={key === 'database' ? OPENLDR_V1_DEFAULT_DB : undefined}
                className={cn(readOnly && 'bg-muted', problem && 'border-destructive')}
                onChange={(e) => { if (!readOnly) onChange({ ...form, [key]: e.currentTarget.value }); }}
              />
              {problem ? <Problem testId={`problem-${key}`}>{t(problem)}</Problem> : null}
              <Help>{t(HELP[key])}</Help>
            </FieldCell>
          </Fragment>
        );
      })}
      {switchesOf(form.role, form.kind).map((key) => (
        <Fragment key={key}>
          <FieldLabel htmlFor={`${idPrefix}-${key}`}>{t(`options.${key}`)}</FieldLabel>
          <FieldCell>
            <div className="flex min-h-9 items-center">
              {/* A switch has no read-only state, so a locked form disables it. */}
              <Switch
                id={`${idPrefix}-${key}`}
                data-testid={`opt-${key}`}
                checked={form[key]}
                disabled={readOnly}
                onCheckedChange={(on) => { if (!readOnly) onChange({ ...form, [key]: on }); }}
              />
            </div>
            <Help>{t(HELP[key])}</Help>
          </FieldCell>
        </Fragment>
      ))}
      </>) : null}
    </FormGrid>
  );
}
