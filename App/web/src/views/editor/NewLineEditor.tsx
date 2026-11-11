import { newUid } from '@plan/core';
import { useState } from 'react';
import { LineEditor } from './LineEditor.tsx';

/** New lines also use the editor's shared typed state and save pipeline. */
export default function NewLineEditor() {
  const [uid] = useState(() => newUid());
  return <LineEditor uid={uid} create />;
}
