import { convertInstantToLocal, convertLocalToInstant, isValidTimeZone, readLocalDateTime } from '@plan/core';
import { getState } from '../../app/store.ts';
import type { CreateNodeRequest } from '../../app/types.ts';
import { openEditor } from '../../app/ui.ts';

export type { CreateNodeRequest } from '../../app/types.ts';
/** The name the other areas use (views: the calendar's «Crear evento») */
export type CreateNodeOptions = CreateNodeRequest;

/**
 * The one way to create a step from any context (AP2_NAVEGAR_AL_CREAR, section 4 «Crear un evento
 * desde la fecha u hora seleccionada»): it opens the common node editor (simple or advanced, per the
 * device preference) with the date, time, line, tab and box of that context, saved with the same
 * validation and command as everywhere. After saving it takes the person to the new step by uid
 * (staying in the calendar or the board when `returnTo.view` says so) and calls `onCreated`; a
 * failed save keeps the draft (date included) in the open editor.
 *
 * Kept small on purpose (the views import it eagerly): the editor itself is loaded on demand.
 * Returns false when nothing can be created here (a shared link reads only, no plan loaded).
 */
export function openCreateNode(opts: CreateNodeOptions = {}): boolean {
  const s = getState();
  if (s.share !== null || !s.data) return false;
  openEditor({ kind: 'create', request: localizeRequest(opts) });
  return true;
}

const deviceZone = (): string | null => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
};

/** «2026-12-03» + «17:30» in `zone` → the same instant as this device's wall time */
function shiftWallTime(day: string, time: string, from: string, to: string): { day: string; time: string } {
  const read = readLocalDateTime(`${day} ${time}`);
  if (!read) return { day, time };
  const local = convertInstantToLocal(convertLocalToInstant(read.local, from), to);
  const pad = (n: number) => String(n).padStart(2, '0');
  return { day: `${local.year}-${pad(local.month)}-${pad(local.day)}`, time: `${pad(local.hour)}:${pad(local.minute)}` };
}

/**
 * Step dates are wall times of this device (the plan stores «YYYY-MM-DD HH:mm»): a slot chosen in
 * another zone is converted, an all-day date never gets a time and is never shifted.
 */
export function localizeRequest(opts: CreateNodeOptions, here: string | null = deviceZone()): CreateNodeOptions {
  const zone = opts.zone;
  if (!zone || !here || zone === here || !isValidTimeZone(zone) || !isValidTimeZone(here) || opts.allDay) return opts;
  const out: CreateNodeOptions = { ...opts };
  if (opts.date && opts.time) {
    const s = shiftWallTime(opts.date, opts.time, zone, here);
    out.date = s.day;
    out.time = s.time;
  }
  if ((opts.endDate ?? opts.date) && opts.endTime) {
    const e = shiftWallTime(opts.endDate ?? (opts.date as string), opts.endTime, zone, here);
    out.endDate = e.day;
    out.endTime = e.time;
  }
  return out;
}
