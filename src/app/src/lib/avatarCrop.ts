import { AVATAR } from '@plan/config';
import { resolveAvatarCrop, type AvatarCrop } from '@plan/core';

/**
 * The square of a profile picture chosen in the preview (REQ_AVATAR_UPLOAD, REQ_AVATAR_SIGNUP): a
 * zoom (1 = the square is as large as the shorter side) and the centre of the square in pixels of
 * the picture (as the browser shows it, already rotated as taken). It becomes the fractions the
 * server receives (AvatarCrop) and the server cuts the same square with resolveAvatarCrop.
 */

export interface CropState {
  zoom: number;
  /** Centre of the square, in pixels of the picture */
  cx: number;
  cy: number;
}

export const ZOOM_MIN = 1;
/** The smallest square the server accepts (AVATAR.minCropFraction of the shorter side) */
export const ZOOM_MAX = 1 / AVATAR.minCropFraction;

/** Side of the square in pixels of the picture */
export const cropSide = (state: CropState, width: number, height: number): number => Math.max(1, Math.min(width, height)) / state.zoom;

/** The square stays inside the picture and the zoom inside its limits */
export function clampCrop(state: CropState, width: number, height: number): CropState {
  const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number.isFinite(state.zoom) ? state.zoom : ZOOM_MIN));
  const half = cropSide({ ...state, zoom }, width, height) / 2;
  const fit = (v: number, size: number) => Math.min(size - half, Math.max(half, Number.isFinite(v) ? v : size / 2));
  return { zoom, cx: fit(state.cx, width), cy: fit(state.cy, height) };
}

/** The largest square, centred */
export const initialCrop = (width: number, height: number): CropState => ({ zoom: ZOOM_MIN, cx: width / 2, cy: height / 2 });

/** The fractions sent to the server */
export function cropOf(state: CropState, width: number, height: number): AvatarCrop {
  const c = clampCrop(state, width, height);
  const side = cropSide(c, width, height);
  const short = Math.max(1, Math.min(width, height));
  return { x: (c.cx - side / 2) / width, y: (c.cy - side / 2) / height, size: side / short };
}

/** Where the server will cut (the same function): the preview draws exactly this square */
export const cropPixels = (state: CropState, width: number, height: number) => resolveAvatarCrop(width, height, cropOf(state, width, height));

/**
 * Dragging the picture in the preview by (dx, dy) screen pixels, in a preview `viewPx` wide: the
 * picture follows the finger, so the square moves the other way.
 */
export function panCrop(state: CropState, dx: number, dy: number, viewPx: number, width: number, height: number): CropState {
  const scale = cropSide(state, width, height) / Math.max(1, viewPx);
  return clampCrop({ ...state, cx: state.cx - dx * scale, cy: state.cy - dy * scale }, width, height);
}

/** Moves the square by a fraction of its side (keyboard: arrows) */
export function nudgeCrop(state: CropState, fx: number, fy: number, width: number, height: number): CropState {
  const side = cropSide(state, width, height);
  return clampCrop({ ...state, cx: state.cx + fx * side, cy: state.cy + fy * side }, width, height);
}

/** Zoom around the centre of the square */
export const zoomCrop = (state: CropState, zoom: number, width: number, height: number): CropState => clampCrop({ ...state, zoom }, width, height);

/**
 * How the preview places the picture (percentages of the square preview): the picture is scaled so
 * the square fills the preview, and shifted so the square is in it.
 */
export function previewPlacement(state: CropState, width: number, height: number): { widthPct: number; leftPct: number; topPct: number } {
  const px = cropPixels(state, width, height);
  return { widthPct: (width / px.side) * 100, leftPct: (-px.left / px.side) * 100, topPct: (-px.top / px.side) * 100 };
}
