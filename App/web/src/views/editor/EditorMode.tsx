import { advancedEditorLabel } from '@plan/i18n';
import { useStore } from '../../app/store.ts';
import { setAdvancedEditor } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';

export function EditorMode({ className = 'editor-mode' }: { className?: string }) {
  const { locale } = useI18n();
  const checked = useStore((state) => state.device.advancedEditor === true);
  return (
    <label className={className}>
      <input type="checkbox" checked={checked} onChange={(event) => setAdvancedEditor(event.target.checked)} />
      <span>{advancedEditorLabel(locale)}</span>
    </label>
  );
}
