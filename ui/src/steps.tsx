import { Fragment, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/cn';
import { api, type AllowedConnector, type DiagnoseResult } from './api';
import { problems, ROLE_FIELDS, type CopyRole, type OptionsField, type OptionsForm } from './options';
import { has, t } from './i18n';
import { Dot, DotsMenu, FieldCell, FormGrid, Heading, Help, MenuItem, Note, Problem } from './parts';
import { StripedEmpty } from '@/components/ui/striped-empty';

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Pick one of the connectors an admin allowed, and optionally test it from its dots menu. */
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
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);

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
      <section className="flex flex-col gap-2">
        <Heading>{t('source.heading')}</Heading>
        <div data-testid="source-none" className="min-h-[8rem]">
          <StripedEmpty className="min-h-[8rem] p-4 text-center">{t('source.none')}</StripedEmpty>
        </div>
      </section>
    );
  }

  const failed = diag?.steps.find((s) => s.status === 'fail');
  const stepName = (id: string) => (has(`diag.${id}`) ? t(`diag.${id}`) : id);

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <Heading>{t('source.heading')}</Heading>
        {connectorId ? (
          <DotsMenu
            testId="diag-menu"
            label={t('source.menu')}
            open={menuOpen}
            onOpenChange={setMenuOpen}
            disabled={running}
            triggerRef={menuButton}
            fallback={() => statusLine.current}
          >
            <MenuItem data-testid="diag-run" onSelect={() => { void check(connectorId); }}>{t('source.check')}</MenuItem>
          </DotsMenu>
        ) : null}
      </div>
      <Help>{t('source.help')}</Help>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('source.heading')}>
        {connectors.map((c) => {
          const on = c.id === connectorId;
          return (
            <Button
              key={c.id}
              type="button"
              variant="outline"
              role="radio"
              aria-checked={on}
              className={cn('h-auto min-w-0 max-w-full flex-col items-start gap-0 whitespace-normal py-2 text-left', on && 'border-primary bg-accent')}
              data-testid={`connector-${c.id}`}
              disabled={disabled}
              onClick={() => { if (!disabled) onPick(c.id); }}
            >
              <span className="font-medium [overflow-wrap:anywhere]">{c.name}</span>
              {c.type ? <span className="text-xs font-normal text-muted-foreground">{c.type}</span> : null}
            </Button>
          );
        })}
      </div>

      {connectorId ? (
        <div className="flex flex-col gap-2">
          <Note tone="muted" ref={statusLine} role="status" tabIndex={-1} className="outline-none">{running ? t('source.checking') : null}</Note>
          {error ? <Note tone="error" testId="diag-error">{t('source.checkError', { error })}</Note> : null}
          {diag ? (
            <>
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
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
      ) : null}
    </section>
  );
}

const HELP: Record<OptionsField, string> = {
  dataDb: 'options.dataDbHelp',
  globalDb: 'options.globalDbHelp',
  dictDb: 'options.dictDbHelp',
  v1Db: 'options.v1DbHelp',
  requestIdPrefix: 'options.requestIdPrefixHelp',
};
const ROLE_NAMES: Record<CopyRole, string> = { source: 'options.role.source', reference: 'options.role.reference' };

/** What this copy is, then its fields: three database names for a source copy, the reference
 *  database and the request id prefix for a reference copy. Each is plain text. There is no free
 *  SQL. It is read-only while a copy is under way. */
export function OptionsStep({ form, onChange, heading, readOnly = false, idPrefix = 'opt' }: {
  form: OptionsForm;
  onChange: (next: OptionsForm) => void;
  heading: string;
  readOnly?: boolean;
  idPrefix?: string;
}) {
  const wrong = readOnly ? {} : problems(form);
  return (
    <section className="flex flex-col gap-3">
      <Heading>{heading}</Heading>
      <FormGrid>
        <Label htmlFor={`${idPrefix}-role`} className="whitespace-nowrap">{t('options.role')}</Label>
        <FieldCell>
          {/* A select has no read-only state, so a locked form disables it. */}
          <Select
            value={form.role}
            disabled={readOnly}
            onValueChange={(v) => { if (!readOnly) onChange({ ...form, role: v === 'reference' ? 'reference' : 'source' }); }}
          >
            <SelectTrigger id={`${idPrefix}-role`} data-testid="opt-role" data-value={form.role} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(['source', 'reference'] as const).map((r) => <SelectItem key={r} value={r} data-value={r}>{t(ROLE_NAMES[r])}</SelectItem>)}
            </SelectContent>
          </Select>
          <Help>{t('options.roleHelp')}</Help>
        </FieldCell>
        {ROLE_FIELDS[form.role].map((key) => {
          const problem = wrong[key];
          return (
            <Fragment key={key}>
              <Label htmlFor={`${idPrefix}-${key}`} className="whitespace-nowrap">{t(`options.${key}`)}</Label>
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
                  className={cn(readOnly && 'bg-muted', problem && 'border-destructive')}
                  onChange={(e) => { if (!readOnly) onChange({ ...form, [key]: e.currentTarget.value }); }}
                />
                {problem ? <Problem testId={`problem-${key}`}>{t(problem)}</Problem> : null}
                <Help>{t(HELP[key])}</Help>
              </FieldCell>
            </Fragment>
          );
        })}
      </FormGrid>
    </section>
  );
}
