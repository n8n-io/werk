import {
  BOT_SHAPES,
  type BotFace as BotFaceId,
  type BotShape,
} from '@n8n-werk/protocol/host-api/bots';
import {type CSSProperties, type ReactNode, useId, useState} from 'react';

import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {cn} from '@/lib/utils';

import {BOT_PALETTES, type BotMood, mix, paletteOf} from './bot-palette';

// Eyes are drawn on a 100×100 face, centred on (50, 52); a shape moves them by its `eyeDy`.
const EYE_X = [37, 63] as const;

/** A puffy cloud: semicircle bumps around a circle, one at the top. */
function puffPath(bumps: number, radius: number): string {
  const at = (deg: number) => {
    const a = (deg * Math.PI) / 180;

    return [50 + radius * Math.cos(a), 50 + radius * Math.sin(a)] as const;
  };

  const step = 360 / bumps;
  const r = radius * Math.sin(Math.PI / bumps);
  const start = at(-90 - step / 2);
  let d = `M${start[0].toFixed(2)} ${start[1].toFixed(2)}`;

  for (let i = 1; i <= bumps; i++) {
    const [x, y] = at(-90 - step / 2 + i * step);
    d += ` A${r.toFixed(2)} ${r.toFixed(2)} 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)}`;
  }

  return `${d}Z`;
}

/**
 * Each shape's outline on the 100×100 face, how far its eyes sit below the middle, and where its highlight catches the
 * light. Every outline fills the same 88-unit box, centred, so a row of mixed shapes reads as one size; the bottom 6
 * units are left for the contact shadow.
 */
const SHAPES: Record<
  BotShape,
  {name: string; d: string; eyeDy: number; glint: [number, number]}
> = {
  orb: {
    name: 'Orb',
    d: 'M50 6A44 44 0 1 1 50 94A44 44 0 1 1 50 6Z',
    eyeDy: 0,
    glint: [36, 24],
  },
  cushion: {
    name: 'Cushion',
    d: 'M50 6C82 6 94 18 94 50C94 82 82 94 50 94C18 94 6 82 6 50C6 18 18 6 50 6Z',
    eyeDy: 0,
    glint: [32, 22],
  },
  drop: {
    name: 'Drop',
    d: 'M50 6C56 18 88 36 88 60C88 80 71 94 50 94C29 94 12 80 12 60C12 36 44 18 50 6Z',
    eyeDy: 9,
    glint: [37, 46],
  },
  puff: {name: 'Puff', d: puffPath(8, 34.5), eyeDy: 1, glint: [36, 27]},
  kitty: {
    name: 'Kitty',
    d: 'M10 58C10 45 14 36 19 30L18 15C18 10.5 21.5 9 25 11.5L39 21C46 19.5 54 19.5 61 21L75 11.5C78.5 9 82 10.5 82 15L81 30C86 36 90 45 90 58C90 80 73 94 50 94C27 94 10 80 10 58Z',
    eyeDy: 8,
    glint: [33, 41],
  },
  ghost: {
    name: 'Ghost',
    d: 'M50 6C74 6 89 23 89 47V83C89 92 81 95 75 90.5C70 86.5 66 86.5 62 90.5C56 96 44 96 38 90.5C34 86.5 30 86.5 25 90.5C19 95 11 92 11 83V47C11 23 26 6 50 6Z',
    eyeDy: -2,
    glint: [33, 22],
  },
};

function Pill({cx, cy, w, h}: {cx: number; cy: number; w: number; h: number}) {
  return <rect x={cx - w / 2} y={cy - h / 2} width={w} height={h} rx={w / 2} />;
}

function Glint({cx, cy}: {cx: number; cy: number}) {
  return <circle cx={cx} cy={cy} r={1.9} fill="#fff" opacity={0.9} />;
}

interface Eyes {
  eyes: ReactNode;
  move?: 'blink' | 'glance' | 'bob' | 'breathe';
  blush?: boolean;
}

/** The eyes for a mood; `bold` for small faces, `glints` where they'd be seen. */
function eyesFor(mood: BotMood, bold: boolean, glints: boolean): Eyes {
  const pills = (
    cy: number,
    w: number,
    h: number,
    glintDx: number,
    glintDy: number,
  ) =>
    EYE_X.map(x => (
      <g key={x}>
        <Pill cx={x} cy={cy} w={w} h={h} />
        {glints && <Glint cx={x + glintDx} cy={cy - h / 2 + glintDy} />}
      </g>
    ));

  switch (mood) {
    case 'working': {
      const [w, h] = bold ? [11, 15] : [9.5, 13.5];

      return {eyes: pills(51, w, h, 1.8, 3.6), move: 'glance'};
    }

    case 'waiting': {
      const [w, h] = bold ? [12.5, 18] : [11, 17];

      return {eyes: pills(49, w, h, 2.2, 4.4), move: 'bob'};
    }

    case 'done':
      return {
        eyes: EYE_X.map(x => (
          <path
            key={x}
            d={`M${x - 7} 55 Q${x} ${bold ? 43 : 45} ${x + 7} 55`}
            fill="none"
            strokeWidth={bold ? 6.5 : 5.5}
            strokeLinecap="round"
          />
        )),
        blush: true,
      };
    case 'asleep':
      return {
        eyes: EYE_X.map(x => (
          <path
            key={x}
            d={`M${x - 7} 51 Q${x} ${bold ? 60 : 58} ${x + 7} 51`}
            fill="none"
            strokeWidth={bold ? 6 : 5}
            strokeLinecap="round"
          />
        )),
        move: 'breathe',
      };

    case 'stuck': {
      // The tops of the eyes slope up toward the middle; round joins soften the corners.
      const [w, h] = bold ? [11, 16] : [9.5, 15];
      const r = w / 2;
      const top = 52 - h / 2;
      const bottom = 52 + h / 2;

      return {
        eyes: EYE_X.map((x, i) => {
          const inner = i === 0 ? x + r : x - r;
          const outer = i === 0 ? x - r : x + r;

          return (
            <g key={x}>
              <path
                d={`M${outer} ${top + 5} L${inner} ${top} L${inner} ${bottom - r} A${r} ${r} 0 0 ${i === 0 ? 1 : 0} ${outer} ${bottom - r}Z`}
                strokeWidth={2.4}
                strokeLinejoin="round"
              />
              {glints && <Glint cx={x + 1.6} cy={top + 7} />}
            </g>
          );
        }),
      };
    }

    default: {
      const [w, h] = bold ? [11, 17] : [9.5, 15];

      return {eyes: pills(52, w, h, 1.8, 4), move: 'blink'};
    }
  }
}

/** A number from a string, so each bot blinks at its own moment. */
function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;

  return Math.abs(h);
}

/**
 * A bot's face: a softly lit body in its colours, with eyes whose expression says what it's doing. The light comes from
 * the top left: one highlight, a rim bright on top and shaded below, and a soft shadow underneath. Detail follows size:
 * under 34px the eyes go bolder and under 32px lose their glints, under 20px the highlight and shadow go too, so a 16px
 * face still reads as a face.
 */
export function BotFace({
  face,
  shape,
  size,
  mood = 'idle',
  seed = '',
  className,
}: {
  face: BotFaceId | undefined;
  /** Absent draws an orb. */
  shape?: BotShape | undefined;
  size: number;
  mood?: BotMood;
  /** Anything unique to the bot, e.g. its id: staggers its blinks from other faces'. */
  seed?: string;
  className?: string;
}) {
  // Gradient ids for url(#…), which React's ids would need escaping for.
  const id = `bf${useId().replace(/[^\w-]/g, '')}`;
  const p = paletteOf(face);
  const s = SHAPES[shape ?? 'orb'] ?? SHAPES.orb;
  const small = size < 28;
  const tiny = size < 20;
  const eyeColor = p.eyes ?? mix(p.deep, '#0c0b1d', 0.8);
  const m = eyesFor(mood, size < 34, size >= 32);
  const clip = `url(#${id}c)`;
  const style = {
    '--blink-delay': `${((hash(seed) % 500) / 100).toFixed(2)}s`,
  } as CSSProperties;

  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox="0 0 100 100"
      className={className}
      style={{...style, flexShrink: 0, overflow: 'visible'}}
    >
      <defs>
        {/* The body stops short of its darkest shade, so dark colours stay clear instead of muddy. */}
        <radialGradient id={`${id}b`} cx="38%" cy="28%" r="78%">
          <stop offset="0" stopColor={p.light} />
          <stop offset=".55" stopColor={p.mid} />
          <stop offset="1" stopColor={mix(p.mid, p.deep, 0.6)} />
        </radialGradient>
        <radialGradient id={`${id}h`} cx="50%" cy="50%" r="50%">
          <stop offset="0" stopColor="#fff" stopOpacity=".8" />
          <stop offset=".6" stopColor="#fff" stopOpacity=".25" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${id}r`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".5" />
          <stop offset=".45" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor={p.deep} stopOpacity=".35" />
        </linearGradient>
        <clipPath id={`${id}c`}>
          <path d={s.d} />
        </clipPath>
      </defs>
      {!tiny && (
        <ellipse cx="50" cy="97" rx="28" ry="3" fill="#000" opacity=".12" />
      )}
      <path d={s.d} fill={`url(#${id}b)`} />
      {!tiny && (
        <ellipse
          cx={s.glint[0]}
          cy={s.glint[1]}
          rx="15"
          ry="7.5"
          transform={`rotate(-28 ${s.glint[0]} ${s.glint[1]})`}
          fill={`url(#${id}h)`}
          clipPath={clip}
        />
      )}
      {/* The rim: the outline stroked twice as wide and clipped to the inside, bright on top and shaded below. */}
      <path
        d={s.d}
        fill="none"
        stroke={`url(#${id}r)`}
        strokeWidth={small ? 5 : 3.5}
        clipPath={clip}
      />
      <g transform={s.eyeDy ? `translate(0 ${s.eyeDy})` : undefined}>
        {m.blush &&
          EYE_X.map(x => (
            <ellipse
              key={x}
              cx={x + (x < 50 ? -7 : 7)}
              cy="66"
              rx="6.5"
              ry="3.6"
              fill={mix(p.deep, '#ff4f7a', 0.6)}
              opacity=".35"
            />
          ))}
        <g
          className="bot-eyes"
          data-move={m.move}
          fill={eyeColor}
          stroke={eyeColor}
          strokeWidth={0}
        >
          {m.eyes}
        </g>
      </g>
    </svg>
  );
}

function Choice({
  picked,
  title,
  onPick,
  children,
}: {
  picked: boolean;
  title: string;
  onPick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={picked}
      title={title}
      onClick={onPick}
      className={cn(
        'flex size-11 cursor-pointer items-center justify-center rounded-[10px] transition-colors duration-(--duration-fast) hover:bg-floor-hover',
        picked && 'bg-selected hover:bg-selected',
      )}
    >
      {children}
    </button>
  );
}

/**
 * The bot's face beside its name, opening its shapes and colours to pick from, each drawn in the other one picked. The
 * picked ones smile; a new bot without a colour shows Graphite until the host gives it one.
 */
export function BotFacePicker({
  face,
  shape,
  onChange,
}: {
  face: BotFaceId | undefined;
  shape: BotShape | undefined;
  onChange: (look: {face?: BotFaceId; shape?: BotShape}) => void;
}) {
  const [open, setOpen] = useState(false);
  const shown = shape ?? 'orb';

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            title="Change look"
            aria-label="Change the bot's shape and colour"
            className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-[10px] transition-colors duration-(--duration-fast) hover:bg-floor-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          />
        }
      >
        <BotFace face={face} shape={shape} size={32} seed="picker" />
      </PopoverTrigger>
      <PopoverContent
        aria-label="Bot appearance"
        align="start"
        sideOffset={8}
        className="w-auto gap-1.5 p-3"
      >
        <span className="px-0.5 type-caption text-muted-soft">Shape</span>
        <div
          role="radiogroup"
          aria-label="Shape"
          className="grid grid-cols-8 gap-1"
        >
          {BOT_SHAPES.map(s => (
            <Choice
              key={s}
              picked={shown === s}
              title={SHAPES[s].name}
              onPick={() => onChange({shape: s})}
            >
              <BotFace
                face={face}
                shape={s}
                size={32}
                mood={shown === s ? 'done' : 'idle'}
                seed={s}
              />
            </Choice>
          ))}
        </div>
        <span className="mt-1.5 px-0.5 type-caption text-muted-soft">
          Colour
        </span>
        <div
          role="radiogroup"
          aria-label="Colour"
          className="grid grid-cols-8 gap-1"
        >
          {(Object.keys(BOT_PALETTES) as BotFaceId[]).map(f => (
            <Choice
              key={f}
              picked={face === f}
              title={BOT_PALETTES[f].name}
              onPick={() => onChange({face: f})}
            >
              <BotFace
                face={f}
                shape={shape}
                size={32}
                mood={face === f ? 'done' : 'idle'}
                seed={f}
              />
            </Choice>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
