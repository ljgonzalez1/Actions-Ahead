import { CHECK_CIRCLE, DEFAULT_METRICS, LABEL_ZOOM, STATION_DRAW as S } from '@plan/config';
import { nextTimer, type CompiledPlan, type DiagramLayout, type LayoutNode, type NodeEval, type PlanNode } from '@plan/core';
import { memo, useState } from 'react';
import { useI18n } from '../../i18n/index.ts';
import { cssVars, laneVar } from '../../lib/colors.ts';
import { stationChip, statusIcon } from '../../lib/describe.ts';
import { fitText, measureUi } from '../../lib/measure.ts';
import { SvgIcon } from '../ui/Icon.tsx';
import { countdownLabel } from '../ui/Countdown.tsx';
import { haloOf, isDot, pulseOf } from './halo.ts';
import type { StationDetail } from './renderPhases.ts';
import { bodyPath } from './shapes.ts';

interface Props {
  plan: CompiledPlan;
  geo: LayoutNode;
  node: PlanNode;
  ne: NodeEval;
  layout: DiagramLayout;
  focused: boolean;
  selected: boolean;
  suggested: boolean;
  /** The goal of its line (green, discreet until done) */
  goal: boolean;
  busy: boolean;
  aria: string;
  laneCode: string;
  now: Date;
  files: number;
  thumbUrl: string | null;
  /** The halo is drawn by the SVG (false: the canvas of effects draws it, see fx.ts) */
  svgHalo: boolean;
  /** Registers the elements the transitions move */
  onRef: (id: string, g: SVGGElement | null, body: SVGPathElement | null) => void;
  /** AP2_RENDER_FASES: what is drawn yet (the box, then the title, the texts, the thumbnail) */
  detail?: StationDetail;
  /** One of the steps selected with Ctrl-click (v0.8.1) */
  multi?: boolean;
  /** Its circle completes it (a step that can be checked, on a plan that can be changed) */
  canCheck?: boolean;
  /** AP2_HERRAMIENTAS: the connections of a step are highlighted (it, its neighbours, the rest dimmed) */
  hl?: 'self' | 'near' | 'dim' | null;
  /** v0.8.1 (views): core's category of the step, as the class «cat-<category>» shared with every view */
  category?: string | null;
}

const CHIP_TEXT = { size: 0.6875, weight: 650 };
const BADGE_TEXT = { size: 0.6875, weight: 800 };
const KIND_TEXT = { size: 0.6875, weight: 650 };

/** Line height of the big title (in its font size) */
const FAR_LINE_H = 1.12;
/** Average width of a character of the big title, in its font size (Roboto Flex at weight 640) */
const FAR_CHAR_EM = 0.56;

/**
 * AP2_TIPOGRAFIA_ZOOM: the title as big as the box allows (one line, or two at a smaller size when
 * it does not fit), capped by LABEL_ZOOM.maxRem, for the zoomed-out view; null when the box is too
 * small for any text. Measured by an estimate (it only has to fit, and it is drawn centred).
 */
export function farTitle(title: string, w: number, h: number, padX: number, R: number): { lines: string[]; size: number; top: number } | null {
  const room = w - 2 * padX;
  const maxSize = LABEL_ZOOM.maxRem * R;
  const fits = (text: string, size: number) => text.length * size * FAR_CHAR_EM <= room;
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (!words.length || room <= 0) return null;
  const tryLines = (n: number): { lines: string[]; size: number } | null => {
    const size = Math.min(maxSize, (h * 0.78) / (n * FAR_LINE_H));
    if (size < R * 0.6) return null;
    const lines: string[] = [];
    let cur = '';
    for (const word of words) {
      const next = cur ? `${cur} ${word}` : word;
      if (fits(next, size) || !cur) cur = next;
      else {
        lines.push(cur);
        cur = word;
      }
    }
    if (cur) lines.push(cur);
    if (lines.length > n) {
      const kept = lines.slice(0, n);
      let last = kept[n - 1] ?? '';
      while (last.length > 1 && !fits(`${last}…`, size)) last = last.slice(0, -1);
      kept[n - 1] = `${last.trimEnd()}…`;
      return { lines: kept, size };
    }
    // A single word longer than the box: cut it
    return { lines: lines.map((l) => (fits(l, size) ? l : `${l.slice(0, Math.max(1, Math.floor(room / (size * FAR_CHAR_EM)) - 1))}…`)), size };
  };
  const one = tryLines(1);
  const two = LABEL_ZOOM.bigTitleLines > 1 ? tryLines(LABEL_ZOOM.bigTitleLines) : null;
  // One line when the whole title fits in it; else two lines (smaller, but the whole title more often)
  const pick = one && !one.lines[0]?.endsWith('…') ? one : (two ?? one);
  if (!pick) return null;
  const total = pick.lines.length * pick.size * FAR_LINE_H;
  return { lines: pick.lines, size: pick.size, top: (h - total) / 2 };
}

/** A station of the diagram. In a collapsed (narrow) line it is drawn as a dot */
export const Station = memo(function Station({
  plan,
  geo,
  node,
  ne,
  layout,
  focused,
  selected,
  suggested,
  goal,
  busy,
  aria,
  laneCode,
  now,
  files,
  thumbUrl,
  svgHalo,
  onRef,
  detail = 'full',
  multi = false,
  canCheck = false,
  hl = null,
  category = null,
}: Props) {
  const { m, fmt } = useI18n();
  // The thumbnail that could not be loaded (by address: another one is tried again)
  const [thumbFailed, setThumbFailed] = useState<string | null>(null);
  const R = layout.rem;
  const M = layout.metrics;
  const { w, h, shape } = geo;
  const extra = `${ne.impossible ? ' impossible' : ''}${ne.risk || ne.atRiskBy.length ? ' risky' : ''}${ne.failAcknowledged ? ' acked' : ''}${goal ? ` goal${ne.done ? ' goal-done' : ''}` : ''}${busy ? ' is-busy' : ''}${multi ? ' is-multi' : ''}${hl ? ` hl-${hl}` : ''}${category ? ` cat-${category}` : ''}`;
  const common = {
    ref: (g: SVGGElement | null) => onRef(node.id, g, (g?.querySelector('path.body') as SVGPathElement | null) ?? null),
    className: `station st-${ne.status} shape-${shape}${extra}`,
    transform: `translate(${(geo.x - w / 2).toFixed(1)} ${(geo.y - h / 2).toFixed(1)})`,
    style: cssVars({ lc: laneVar(node.lane) }),
    'data-node': node.id,
    role: 'button',
    tabIndex: focused ? 0 : -1,
    'aria-label': node.title,
    'aria-describedby': `desc-${node.uid}`,
    'aria-pressed': node.checkable ? ne.record.checked : undefined,
    'aria-selected': multi || undefined,
    'aria-busy': busy || undefined,
  } as const;
  const multiRing = multi ? <rect className="multi-ring" x={-S.ringGap * 1.6} y={-S.ringGap * 1.6} width={w + 3.2 * S.ringGap} height={h + 3.2 * S.ringGap} rx={S.ringRadius * R * 1.2} /> : null;
  const desc = <desc id={`desc-${node.uid}`}>{aria}</desc>;
  const pulse = pulseOf(ne);
  const halo = svgHalo ? haloOf(geo, node, ne, suggested, R) : null;
  const haloClass = `halo${halo && halo !== 'plain' ? ` ${halo}` : ''}`;
  const spinner = busy ? (
    <g className="station-busy" transform={`translate(${w - S.statusIcon * R * 0.9} ${-S.statusIcon * R * 0.1})`} aria-hidden="true">
      <circle className="busy-track" r={S.statusIcon * R * 0.42} cx={S.statusIcon * R * 0.4} cy={S.statusIcon * R * 0.4} />
      <circle className="busy-arc" r={S.statusIcon * R * 0.42} cx={S.statusIcon * R * 0.4} cy={S.statusIcon * R * 0.4} pathLength={100} />
    </g>
  ) : null;

  // Collapsed: a dot (the status in its fill)
  if (isDot(geo, R)) {
    const rr = Math.min(w, h) / 2;
    return (
      <g {...common}>
        {desc}
        {halo && <circle className={haloClass} cx={w / 2} cy={h / 2} r={rr} />}
        {multi && <circle className="multi-ring" cx={w / 2} cy={h / 2} r={rr + S.ringGap * 1.6} />}
        <path className="body dot" d={bodyPath('junction', w, h, R)} />
        {ne.status === 'failed' && <circle className="dot-failed" cx={w / 2} cy={h / 2} r={Math.max(1, rr * S.failedDot)} />}
      </g>
    );
  }

  const d = bodyPath(shape, w, h, R);
  const ring = S.ringGap;

  if (shape === 'junction') {
    return (
      <g {...common}>
        {desc}
        {selected && <rect className="selected-ring" x={-ring} y={-ring} width={w + 2 * ring} height={h + 2 * ring} rx={(h + 2 * ring) / 2} />}
        {multiRing}
        <path className="body" d={d} />
        {detail !== 'box' && (
          <text className="jt" x={w / 2} y={h / 2} dy="0.35em" textAnchor="middle">
            {m.kinds.junction.toLocaleUpperCase(fmt.tag)}
          </text>
        )}
      </g>
    );
  }

  const padX = M.padX * R;
  const isNote = shape === 'note';
  const lineH = (isNote ? M.noteLineH : M.lineH) * R;
  const descLineH = (M.descLineH ?? DEFAULT_METRICS.descLineH) * R;
  const iconSize = S.statusIcon * R;
  const label = (
    <text className="label">
      {geo.lines.map((line, i) => (
        <tspan key={i} x={padX} y={geo.titleTop + lineH * i + lineH * S.baseline}>
          {line}
        </tspan>
      ))}
    </text>
  );
  const description = geo.desc.length ? (
    <text className="desc">
      {geo.desc.map((line, i) => (
        <tspan key={i} x={padX} y={geo.descTop + descLineH * i + descLineH * S.baseline}>
          {line}
        </tspan>
      ))}
    </text>
  ) : null;

  if (shape === 'start') {
    const headerH = M.headerH * R;
    return (
      <g {...common}>
        {desc}
        {selected && <rect className="selected-ring" x={-ring} y={-ring} width={w + 2 * ring} height={h + 2 * ring} rx={(h + 2 * ring) / 2} />}
        <path className="body" d={d} />
        {detail === 'box' ? null : (
          <>
            <circle className="live" cx={padX + S.liveDotX * R} cy={M.padTop * R + headerH / 2} r={S.liveDotR * R} />
            <text className="clock" x={padX + S.clockX * R} y={M.padTop * R + headerH / 2} dy="0.35em">
              {`${fmt.day(now)} · ${fmt.time(now)}`}
            </text>
            {label}
          </>
        )}
      </g>
    );
  }

  const padTop = M.padTop * R;
  const headerH = isNote ? 0 : M.headerH * R;
  const badgeW = Math.max(S.badgeMinW * R, measureUi(laneCode, BADGE_TEXT.size, BADGE_TEXT.weight, R) + S.badgePad * R);
  // The countdown (D:HH:MM) wins over the other chips while it runs
  const timer = geo.hasChips ? nextTimer(ne, now) : null;
  const base = geo.hasChips && !timer ? stationChip(plan, node, ne, now) : null;
  const chipH = M.chipH * R;
  const timerIcon = timer ? chipH * 0.62 : 0;
  const chipText = timer ? countdownLabel(timer.countdown) : base ? fitText(base.text, w - padX * 2 - S.chipPad * R, CHIP_TEXT.size, CHIP_TEXT.weight, R) : '';
  const hasChip = !!timer || !!base;
  const chipW = hasChip ? Math.min(w - padX * 2, measureUi(chipText, CHIP_TEXT.size, CHIP_TEXT.weight, R) + S.chipPad * R + timerIcon) : 0;
  const tone = timer ? (timer.countdown.days === 0 ? 'warn' : 'timer') : base?.tone === 'neutral' ? '' : (base?.tone ?? '');
  const flag = pulse === 'upcoming' ? m.diagram.flagSoon : suggested ? m.diagram.flagNext : null;
  const flagW = S.flagW * R - padX;
  const flagH = S.flagH * R;
  const kind = `${m.kinds[node.kind]}${node.series ? ` ${node.series.n}/${node.series.total}` : ''}${files > 0 ? ` · ${m.chips.files({ n: files })}` : ''}`;
  const kindX = padX + badgeW + S.kindGap * R;
  const kindText = fitText(kind, w - padX - iconSize - S.kindGap * R - kindX, KIND_TEXT.size, KIND_TEXT.weight, R);
  const clipId = `thumb-${node.uid}`;
  const thumbIcon = geo.thumb ? Math.min(geo.thumb.w, geo.thumb.h) * 0.4 : 0;

  // AP2_TIPOGRAFIA_ZOOM: zoomed out, one big title fills the box instead of the content (CSS shows it below ZOOM.farLevel)
  const far = detail !== 'box' ? farTitle(node.title, w, h, padX, R) : null;
  const checkR = iconSize * CHECK_CIRCLE.hitScale;
  const checkX = w - padX - iconSize / 2;
  const checkY = padTop + iconSize / 2;
  return (
    <g {...common}>
      {desc}
      {halo && <path className={haloClass} d={d} />}
      {selected && <rect className="selected-ring" x={-ring} y={-ring} width={w + 2 * ring} height={h + 2 * ring} rx={S.ringRadius * R} />}
      {multiRing}
      <path className="body" d={d} />
      {far && (
        <text className="far-title" style={{ fontSize: `${far.size.toFixed(1)}px` }} aria-hidden="true">
          {far.lines.map((line, i) => (
            <tspan key={i} x={w / 2} y={far.top + far.size * FAR_LINE_H * i + far.size * S.baseline * FAR_LINE_H} textAnchor="middle">
              {line}
            </tspan>
          ))}
        </text>
      )}
      {detail === 'box' ? null : (
        <g className="station-content">
          {shape === 'doc' && <path className="body-fold" d={`M${w - S.docFold * R},0 V${S.docFold * R} H${w}`} fill="none" />}
          {!isNote && (
            <>
              <rect className="badge" x={padX} y={padTop} width={badgeW} height={headerH} rx={headerH / 2} />
              <text className="badge-text" x={padX + badgeW / 2} y={padTop + headerH / 2} dy="0.35em" textAnchor="middle">
                {laneCode}
              </text>
              <text className="kind" x={kindX} y={padTop + headerH / 2} dy="0.35em">
                {kindText}
              </text>
              <SvgIcon className="status-icon" name={goal ? 'goal' : statusIcon(node.kind, ne)} x={w - padX - iconSize} y={padTop} size={iconSize} />
              {canCheck && detail !== 'title' && (
                // v0.8.1: the circle completes the step (or unchecks it); the same rules as the sheet. Pointer only: Space does it with the keyboard
                <circle className="check-hit" data-check={node.id} cx={checkX} cy={checkY} r={checkR} aria-hidden="true">
                  <title>{ne.record.checked ? m.sheet.uncheck : m.areas.diagram.node.checkCircle}</title>
                </circle>
              )}
            </>
          )}
          {label}
          {detail !== 'title' && description}
          {detail === 'full' && geo.thumb && thumbUrl && (
            <g className="thumb">
              <clipPath id={clipId}>
                <rect x={geo.thumb.x} y={geo.thumb.y} width={geo.thumb.w} height={geo.thumb.h} rx={S.chipRadius * R} />
              </clipPath>
              <rect className="thumb-bg" x={geo.thumb.x} y={geo.thumb.y} width={geo.thumb.w} height={geo.thumb.h} rx={S.chipRadius * R} />
              {thumbFailed === thumbUrl ? (
                // A picture that cannot be loaded: its place keeps an icon, never a broken picture
                <SvgIcon className="thumb-missing" name="image" x={geo.thumb.x + (geo.thumb.w - thumbIcon) / 2} y={geo.thumb.y + (geo.thumb.h - thumbIcon) / 2} size={thumbIcon} />
              ) : (
                <image href={thumbUrl} x={geo.thumb.x} y={geo.thumb.y} width={geo.thumb.w} height={geo.thumb.h} preserveAspectRatio="xMidYMid slice" clipPath={`url(#${clipId})`} onError={() => setThumbFailed(thumbUrl)} />
              )}
            </g>
          )}
          {hasChip && detail !== 'title' && (
            <g className={`chip${timer ? ' chip-timer' : ''}`}>
              <rect className={`chip-bg ${tone}`} x={padX} y={geo.chipTop} width={chipW} height={chipH} rx={S.chipRadius * R} />
              {timer && <SvgIcon className={`chip-icon ${tone}`} name={timer.kind === 'start' ? 'hourglass' : 'timer'} x={padX + S.chipTextPad * R} y={geo.chipTop + (chipH - timerIcon) / 2} size={timerIcon} />}
              <text className={`chip-text ${tone}`} x={padX + S.chipTextPad * R + (timer ? timerIcon + S.chipTextPad * R * 0.6 : 0)} y={geo.chipTop + chipH / 2} dy="0.35em">
                {chipText}
              </text>
              {timer && <title>{timer.kind === 'start' ? m.timers.startsIn : m.timers.endsIn}</title>}
            </g>
          )}
        </g>
      )}
      {flag && detail !== 'box' && (
        <g className={`next-flag${pulse === 'upcoming' ? ' upcoming' : ''}`} transform={`translate(${w - S.flagW * R} ${-S.flagLift * R})`} aria-hidden="true">
          <rect width={flagW} height={flagH} rx={flagH / 2} />
          <text x={flagW / 2} y={flagH / 2} dy="0.35em" textAnchor="middle">
            {flag}
          </text>
        </g>
      )}
      {spinner}
    </g>
  );
});
