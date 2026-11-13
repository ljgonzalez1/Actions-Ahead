import { useEffect, useState } from 'react';
import { setRecordingKeys } from '../../app/commands.ts';
import { bindingConflicts, bindingProblems, bindingsOf, chordsOfEvent, commandById, isCustomBinding, listCommands, resetAllBindings, setBinding, type BindingProblem, type Command, type KeyChord } from '../../app/shortcuts.ts';
import { announce } from '../../lib/announce.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { GROUP_ORDER, keysText, useCommandsVersion } from '../ui/KeyMapOverlay.tsx';

/**
 * Owner's request: the keyboard shortcuts of this device, from Settings. Each command shows its keys
 * now; «Change» records new keys (Escape cancels), refused with the reason when they are taken by
 * another command or kept by the browser or the system, or when they would get in the way of
 * typing. Escape and Enter are fixed. The choice is kept on this device only.
 */

function problemText(m: ReturnType<typeof useI18n>['m'], p: BindingProblem): string {
  const s = m.areas.diagram.shortcuts;
  switch (p.kind) {
    case 'conflict':
      return s.conflict({ command: commandById(p.with)?.label() ?? p.with });
    case 'reserved':
      return s.reserved[p.reserved];
    case 'fixed':
      return s.fixed;
    default:
      return s.unknown;
  }
}

function Row({ cmd, recording, onRecord }: { cmd: Command; recording: boolean; onRecord: (id: string | null) => void }) {
  const { m } = useI18n();
  const s = m.areas.diagram.shortcuts;
  const [error, setError] = useState<string | null>(null);
  const keys = keysText(bindingsOf(cmd.id), m.areas.diagram.keyNames);
  const fixed = cmd.rebindable === false;
  const custom = isCustomBinding(cmd.id);
  const record = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    // The keys pressed here are the new shortcut: nothing else may run them
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      setError(null);
      onRecord(null);
      return;
    }
    if (e.repeat) return;
    const chord: KeyChord | undefined = chordsOfEvent(e.nativeEvent)?.[0];
    if (!chord) return;
    const problems = bindingProblems(cmd.id, chord);
    if (problems.length) {
      const text = problems.map((p) => problemText(m, p)).join(' ');
      setError(text);
      announce(text);
      return;
    }
    setBinding(cmd.id, chord);
    setError(null);
    onRecord(null);
    announce(s.saved({ command: cmd.label() }));
  };
  return (
    <li className="shortcut-row">
      <div className="min-w-0 flex-1">
        <p className="list-title">{cmd.label()}</p>
        {cmd.where && <p className="list-sub">{cmd.where()}</p>}
        <p className="shortcut-keys" aria-label={s.current}>
          {keys.length ? (
            keys.map((x) => (
              <kbd key={x} className="kbd">
                {x}
              </kbd>
            ))
          ) : (
            <span className="muted small">{m.areas.diagram.keymap.noKey}</span>
          )}
          {custom && <span className="tag tag-soft">{s.custom}</span>}
        </p>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>
      {fixed ? (
        <span className="muted small">{s.fixed}</span>
      ) : recording ? (
        <button type="button" className="btn btn-tonal btn-sm shortcut-recording" autoFocus onKeyDown={record} onBlur={() => onRecord(null)} aria-label={s.recordLabel({ command: cmd.label() })}>
          <Icon name="keyboard" />
          {s.recording}
        </button>
      ) : (
        <div className="shortcut-actions">
          <button type="button" className="btn btn-text btn-sm" onClick={() => onRecord(cmd.id)} aria-label={s.changeLabel({ command: cmd.label() })}>
            {s.change}
          </button>
          {custom && (
            <button
              type="button"
              className="btn btn-text btn-sm"
              onClick={() => {
                setBinding(cmd.id, null);
                setError(null);
                announce(s.resetDone({ command: cmd.label() }));
              }}
              aria-label={s.resetLabel({ command: cmd.label() })}
            >
              {s.reset}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

export function ShortcutSettings({ compact }: { compact: boolean }) {
  const { m } = useI18n();
  const s = m.areas.diagram.shortcuts;
  useCommandsVersion();
  const [recording, setRecording] = useState<string | null>(null);
  useEffect(() => {
    setRecordingKeys(recording !== null);
    return () => setRecordingKeys(false);
  }, [recording]);
  const commands = listCommands().filter((c) => !c.element);
  const conflicts = bindingConflicts();
  const anyCustom = commands.some((c) => isCustomBinding(c.id));
  return (
    <div className="stack-sm">
      <p className="field-hint">{compact ? s.phoneHint : s.hint}</p>
      {conflicts.length > 0 && (
        <div className="callout callout-warn" role="status">
          <Icon name="warning" />
          <p>{conflicts.map((c) => s.clash({ a: commandById(c.a)?.label() ?? c.a, b: commandById(c.b)?.label() ?? c.b })).join(' ')}</p>
        </div>
      )}
      {GROUP_ORDER.map((g) => {
        const list = commands.filter((c) => c.group === g);
        if (!list.length) return null;
        return (
          <section key={g} aria-label={m.areas.diagram.keymap.groups[g]}>
            <h4 className="section-label">{m.areas.diagram.keymap.groups[g]}</h4>
            <ul className="card card-list shortcut-list">
              {list.map((c) => (
                <Row key={c.id} cmd={c} recording={recording === c.id} onRecord={setRecording} />
              ))}
            </ul>
          </section>
        );
      })}
      {anyCustom && (
        <button
          type="button"
          className="btn btn-outlined btn-sm self-start"
          onClick={() => {
            resetAllBindings();
            announce(s.resetAllDone);
          }}
        >
          <Icon name="refresh" />
          {s.resetAll}
        </button>
      )}
    </div>
  );
}
