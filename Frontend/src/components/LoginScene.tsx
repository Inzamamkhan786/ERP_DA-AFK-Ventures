import type { CSSProperties } from 'react';

/** The picture beside the sign-in form: warehouse racks, cartons, folded clothes and the DA AFK van. Decoration only. */

const CARTON = '#d9a566';
const CARTON_DARK = '#c98f4e';
const SKY = '#5fa3f7';
const GOLD = '#fbd04f';
const MUSTARD = '#e5b93f';
const CREAM = '#f7efe0';
const RED = '#b8344c';
const GREEN = '#2f8f74';

const SHELVES = [196, 306, 416];

/** x, the shelf it stands on, width, height, colour */
const CARTONS: [number, number, number, number, string][] = [
  [72, 196, 88, 66, CARTON], [168, 196, 70, 50, CARTON_DARK],
  [176, 306, 96, 74, CARTON], [282, 306, 84, 48, CARTON_DARK],
  [72, 416, 110, 78, CARTON_DARK], [192, 416, 84, 58, CARTON],
  [536, 196, 104, 72, CARTON], [650, 196, 80, 52, CARTON_DARK],
  [440, 306, 82, 56, CARTON_DARK], [634, 306, 100, 76, CARTON],
  [440, 416, 96, 66, CARTON], [650, 416, 84, 54, CARTON_DARK],
  [76, 520, 108, 74, CARTON], [192, 520, 92, 62, CARTON_DARK],
  [444, 520, 90, 60, CARTON_DARK], [544, 520, 108, 76, CARTON],
];

/** x, the shelf it stands on, colours from the bottom up */
const CLOTHES: [number, number, string[]][] = [
  [258, 196, [SKY, CREAM, MUSTARD, RED]],
  [76, 306, ['#8d2338', GOLD, CREAM, SKY, GREEN]],
  [290, 416, [MUSTARD, '#fff', RED]],
  [442, 196, [CREAM, RED, SKY]],
  [538, 306, [GREEN, '#fff', GOLD, SKY]],
  [554, 416, [RED, CREAM, MUSTARD, GREEN]],
];

/**
 * Smoke and dust are left hanging where the van was, so each puff needs the moment it appears and how much of the
 * drive was still to go. Both come from the van's own timing: keep this the same as --van-drive in login.css.
 */
const DRIVE = { seconds: 5.5, delay: 0.6, curve: [0.3, 0.5, 0.4, 1] };

function puffs(count: number, size: number) {
  const [x1, y1, x2, y2] = DRIVE.curve;
  const at = (s: number, a: number, b: number) => 3 * (1 - s) ** 2 * s * a + 3 * (1 - s) * s ** 2 * b + s ** 3;
  return Array.from({ length: count }, (_, i) => {
    const s = (i + 0.5) / count;
    const vary = ((i * 7) % 10) / 10; // an uneven but fixed spread, so the cloud does not look like a pattern
    const slowing = 1 - 0.55 * s; // less smoke and dust as the van slows down
    return {
      r: size * (0.75 + vary * 0.5) * slowing,
      style: {
        '--puff-rest': (1 - at(s, y1, y2)).toFixed(4),
        '--puff-rise': `${-Math.round(size * (0.5 + vary * 0.7))}px`,
        '--puff-delay': `${(DRIVE.delay + DRIVE.seconds * at(s, x1, x2)).toFixed(2)}s`,
        '--puff-time': `${(1.9 + vary * 1.1).toFixed(2)}s`,
      } as CSSProperties,
    };
  });
}

const SMOKE = puffs(46, 58);
const DUST = puffs(50, 44);

export function LoginScene() {
  return (
    <svg className="login-scene" viewBox="0 70 876 510" preserveAspectRatio="xMidYMax meet" aria-hidden="true">
      {/* wider than the drawing, so the floor reaches both edges on any screen */}
      <rect x="-2000" y="516" width="4876" height="64" fill="#0f1d31" />
      <path d="M-2000 516H2876" stroke="#3b6ea9" strokeWidth="2" />

      {[52, 420].map((x) => (
        <g key={x} transform={`translate(${x} 0)`}>
          {SHELVES.map((y) => <rect key={y} y={y} width="336" height="9" rx="2" fill={SKY} />)}
          <path d="M4 92V520M332 92V520" stroke="#3b74b5" strokeWidth="9" strokeLinecap="round" />
        </g>
      ))}

      {CARTONS.map(([x, base, width, height, colour]) => (
        <g key={`${x}-${base}`} transform={`translate(${x} ${base - height})`}>
          <rect width={width} height={height} rx="3" fill={colour} />
          <rect x={width / 2 - 6} width="12" height={height} fill="#fff" opacity=".28" />
          <rect x={width - 25} y={height - 17} width="17" height="9" rx="1.5" fill="#fff" opacity=".85" />
        </g>
      ))}

      {CLOTHES.map(([x, base, colours]) => (
        <g key={`${x}-${base}`}>
          {colours.map((colour, i) => <rect key={i} x={x} y={base - 13 * (i + 1)} width="78" height="11.5" rx="5" fill={colour} />)}
        </g>
      ))}

      <defs>
        <radialGradient id="login-smoke"><stop offset="0" stopColor="#eef2f7" stopOpacity=".8" /><stop offset=".5" stopColor="#d3dbe6" stopOpacity=".48" /><stop offset="1" stopColor="#c3cddb" stopOpacity="0" /></radialGradient>
        <radialGradient id="login-dust"><stop offset="0" stopColor="#e6cfab" stopOpacity=".85" /><stop offset=".5" stopColor="#d0b48c" stopOpacity=".5" /><stop offset="1" stopColor="#c7ab84" stopOpacity="0" /></radialGradient>
      </defs>
      {SMOKE.map(({ r, style }, i) => (
        <g key={i} className="login-puff" style={style}><circle cx="394" cy="486" r={r} fill="url(#login-smoke)" /></g>
      ))}

      {/* drives in from the left once and parks here; people who ask for less motion see it already parked */}
      <g className="login-van">
        <g transform="translate(404 334)">
          <ellipse cx="212" cy="190" rx="226" ry="9" fill="#081424" opacity=".7" />
          <g className="login-van-body">
            <rect width="288" height="160" rx="12" fill="#fff" />
            <path d="M296 44h66q12 0 18 10l34 50q6 9 6 18v38H296Z" fill={GOLD} />
            <path d="M318 62h40q6 0 10 6l24 36h-74Z" fill="#16304f" />
            <rect y="146" width="420" height="16" rx="5" fill="#0c1a2d" />
            <rect x="406" y="126" width="13" height="12" rx="3" fill="#fff" />
            {/* the logo file has empty space around the mark; this shows only the mark */}
            <svg x="73" y="36" width="142" height="82" viewBox="84 197 646 373">
              <image href="/da-afk-logo-dark.png" width="768" height="768" />
            </svg>
          </g>
          {[74, 346].map((x) => (
            <g key={x} className="login-van-wheel">
              <circle cx={x} cy="164" r="30" fill="#0a1626" />
              <circle cx={x} cy="164" r="15" fill="#c7d5e6" />
              <path d={`M${x - 15} 164h30M${x} 149v30`} stroke="#4d627c" strokeWidth="4" />
              <circle cx={x} cy="164" r="5" fill="#4d627c" />
            </g>
          ))}
        </g>
      </g>

      {/* low and wide, in front of the rear wheel */}
      {DUST.map(({ r, style }, i) => (
        <g key={i} className="login-puff login-puff-dust" style={style}><ellipse cx="446" cy="518" rx={r * 1.5} ry={r * 0.7} fill="url(#login-dust)" /></g>
      ))}
    </svg>
  );
}
