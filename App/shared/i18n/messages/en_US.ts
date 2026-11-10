import type { Fmt } from '../src/types.ts';
import messages from './en_CA.ts';

/** US vocabulary with date and number formatting supplied by the active locale. */
export default function messagesUS(f: Fmt) {
  return messages(f);
}
