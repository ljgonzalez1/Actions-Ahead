import { useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { commandContext } from '../../app/commands.ts';
import { availabilityOf, bindingsOf, commandsVersion, formatChord, listCommands, subscribeCommands, type Command, type CommandGroup, type KeyChord, type KeyNames } from '../../app/shortcuts.ts';
import { useI18n } from '../../i18n/index.ts';

/**
 * REQ_SHORTCUTS_CTRL: the key map, shown while Ctrl is held alone on the desktop presentation (the
 * shell mounts it only then: never on phones, never focusable, it takes no keys). It is generated
 * from the command registry with the keys of this device, says which commands can be used here and
 * now, where each works and the way to do the same without the keyboard.
 */

export const GROUP_ORDER: readonly CommandGroup[] = ['views', 'plan', 'edit', 'diagram', 'general'];

export function useCommandsVersion(): number {
  return useSyncExternalStore(subscribeCommands, commandsVersion, commandsVersion);
}

/** The keys of a command for people: its first binding and, for digits, its numpad twin left out */
export function keysText(chords: readonly KeyChord[], names: KeyNames): string[] {
  const out: string[] = [];
  for (const c of chords) {
    if (/^Numpad\d$/.test(c.code) && chords.some((o) => o.code === c.code.replace('Numpad', 'Digit') && o.mod === c.mod && o.alt === c.alt && o.shift === c.shift)) continue;
    out.push(formatChord(c, names));
  }
  return out;
}

export function KeyMapOverlay() {
  const { m } = useI18n();
  useCommandsVersion();
  const k = m.areas.diagram.keymap;
  const ctx = commandContext(typeof document === 'undefined' ? null : document.activeElement);
  const byGroup = new Map<CommandGroup, Command[]>();
  for (const c of listCommands()) byGroup.set(c.group, [...(byGroup.get(c.group) ?? []), c]);
  return createPortal(
    <div className="keymap" role="note" aria-label={k.title} aria-live="polite">
      <div className="keymap-card glass-strong">
        <p className="keymap-title">{k.title}</p>
        <p className="keymap-hint">{k.hint}</p>
        <div className="keymap-groups">
          {GROUP_ORDER.filter((g) => byGroup.has(g)).map((g) => (
            <section key={g} className="keymap-group" aria-label={k.groups[g]}>
              <h3>{k.groups[g]}</h3>
              <ul>
                {(byGroup.get(g) ?? []).map((c) => {
                  const a = c.element ? { ok: true } : availabilityOf(c, ctx);
                  const keys = keysText(bindingsOf(c.id), m.areas.diagram.keyNames);
                  return (
                    <li key={c.id} className={a.ok ? '' : 'is-off'}>
                      <span className="keymap-keys">
                        {keys.length ? (
                          keys.map((x) => (
                            <kbd key={x} className="kbd">
                              {x}
                            </kbd>
                          ))
                        ) : (
                          <span className="muted">{k.noKey}</span>
                        )}
                      </span>
                      <span className="keymap-text">
                        <span className="keymap-label">{c.label()}</span>
                        {c.where && <span className="keymap-where">{c.where()}</span>}
                        {!a.ok && 'reason' in a && a.reason && <span className="keymap-off">{a.reason}</span>}
                        {c.alternative && <span className="keymap-alt">{k.alsoFrom({ where: c.alternative() })}</span>}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
