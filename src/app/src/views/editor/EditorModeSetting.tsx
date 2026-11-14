import { setDevicePref, useDevicePref } from '../../app/device.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { readEditorMode } from './draft/draft.ts';

/**
 * AP2_EDITOR_AJUSTE: the checkbox of Settings «Show the advanced settings in the editor». Unchecked
 * (the default) is the guided mode. It is a preference of THIS device (offline area: `editorMode`),
 * so another device of the same account keeps its own; an editor that is open changes its
 * presentation at once and keeps its draft.
 */
export function EditorModeSetting() {
  const { m } = useI18n();
  const x = m.areas.editor.setting;
  const advanced = readEditorMode(useDevicePref('editorMode')) === 'advanced';
  return (
    <div className="card card-list">
      <label className="list-row">
        <Icon name="tune" />
        <span className="min-w-0 flex-1">
          <span className="list-title">{x.label}</span>
          <span className="list-sub">{x.hint}</span>
        </span>
        <input type="checkbox" className="list-check" checked={advanced} onChange={(e) => setDevicePref('editorMode', e.target.checked ? 'advanced' : 'simple')} />
      </label>
    </div>
  );
}
