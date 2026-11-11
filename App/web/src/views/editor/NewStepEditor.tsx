import { newUid } from '@plan/core';
import { useState } from 'react';
import { StepEditor } from './StepEditor.tsx';

/** Creation uses the same typed draft, validators and save command as edits. */
export default function NewStepEditor({ line, date, time }: { line: string | null; date?: string; time?: string }) {
  const [uid] = useState(() => newUid());
  return <StepEditor uid={uid} create={{ line, date, time }} />;
}
