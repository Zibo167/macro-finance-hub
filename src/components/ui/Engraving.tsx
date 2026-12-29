// Repeated architectural details share a single engraved plate in the exported SVG.
function Architecture() {
  return (
    <defs>
      <pattern id="etch" width="2.4" height="2.4" patternUnits="userSpaceOnUse">
        <path d="M0 .5H2.4" strokeWidth=".85" />
      </pattern>
      <pattern id="shade" width="3" height="3" patternUnits="userSpaceOnUse">
        <path d="M0 1H3M1 0V3" strokeWidth="1.15" />
      </pattern>
      <pattern id="teeth" width="5" height="5" patternUnits="userSpaceOnUse">
        <path d="M0 0h2v4h2V0" strokeWidth=".7" />
      </pattern>
      <g id="column" strokeWidth=".8">
        <path d="M-9 10H9l1.9 110h-22Z" />
        <path d="M-9 10H9l1.9 110H3V10Z" fill="url(#etch)" />
        <path d="M-10 119 -8 12m1 107 1.5-107M-4 119 -3 12m2 107 .5-107M2 119 2 12m3 107L4.5 12M8 119 7 12" strokeWidth="1.1" />
        <path d="M-9 13H9v5l-17-3zM8 12h1l2 107H9z" fill="currentColor" />
        <path d="M-10 12v-2l-3-6h26l-3 6v2zM-14 0h28v4h-28zM-13 2h26M-9 7H9M-10 10H10M-9 14H9" />
        {[-10, 10].map(x => (
          <g key={x}><circle cx={x} cy="7" r="3.5" /><circle cx={x} cy="7" r="1.6" /></g>
        ))}
        <path d="M-10 118h20v2l2 2v2h1v3h-26v-3h1v-2l2-2zM-11 121h22m-24 3h26m-25 2h24" />
      </g>
      <g id="window" strokeWidth=".8">
        <path d="M0 0h18v59H0zM-3 1h24v3H-3ZM-2 57h22v3H-2Z" />
        <path d="M2 5h14v51H2Z" fill="url(#shade)" />
        <path d="M4 8h10v47H4ZM9 8v47M4 20h10M4 32h10M4 44h10" stroke="var(--bg-canvas)" fill="none" strokeWidth=".7" />
      </g>
      <g id="cornice">
        <path d="M-8 0H267v4H-8zM-4 4h267v4H-4zm2 4h263v4H-2zm2 4h259v15H0Zm-3 15h265v3H-3Z" />
        <path d="M-7 2H267M-2 9H261M0 14H259M0 25H259" strokeWidth=".8" />
        <path d="M-4 4h267v4H-4zM0 16h259v7H0Z" fill="url(#teeth)" />
      </g>
      <g id="side">
        <path d="M0 0H154v157H0Z" fill="url(#etch)" />
        <use href="#cornice" transform="scale(.59 1)" />
        {[0, 1, 2, 3].map(i => (
          <g key={i} transform={`translate(${i * 38} 0)`}>
            <use href="#window" transform="translate(18 77) scale(.89 1)" />
            <use href="#column" transform="translate(8 30) scale(.64 1)" />
          </g>
        ))}
        <path d="M0 0H154v157H0Z" fill="url(#shade)" opacity=".55" />
      </g>
      <path id="pediment" d="M-9 0 129.5-61 268 0z" />
      <g id="portico">
        <path d="M0 28h259v129H0z" />
        <path d="M0 28h259v129H0z" fill="url(#etch)" />
        <path d="M0 28h259v20L0 41Z" fill="url(#shade)" />
        <path d="M0 64h259v5H0zm0 78h259v4H0z" fill="url(#etch)" />
        {[0, 1, 2, 3, 4, 5, 6].map(i => (
          <use key={i} href="#window" x={22 + i * 33} y="79" />
        ))}
        {[0, 1, 2, 3, 4, 5, 6, 7].map(i => (
          <use key={i} href="#column" x={14 + i * 33} y="30" />
        ))}
        <use href="#cornice" />
        <use href="#pediment" />
        <path d="M-2 0 129.5-58 261 0M5 0l124.5-55L254 0M15 0l114.5-51L244 0" />
        <path d="M18 -1l111.5-49L241-1z" fill="url(#etch)" />
        <path d="M24-2l105.5-46L235-2 130-43z" fill="currentColor" />
        <g transform="translate(129.5 -21)">
          <circle r="16" /><circle r="13" fill="url(#etch)" /><circle r="9" />
          <path d="M0-7 2-2 7 0 2 2 0 7 -2 2 -7 0 -2-2Z" fill="currentColor" />
          {[1, -1].map(s => (
            <g key={s} transform={`scale(${s} 1)`}>
              <path d="M12 16Q24 13 30-8 22-4 21 4L19-3Q15 6 16 11 32 1 42 4L23 11 54 6 71 15 28 13 17 17Z" />
              <path d="m26 11 21-2 12 5M66 16h24M10 17Q23 10 26-2" fill="none" />
            </g>
          ))}
        </g>
      </g>
    </defs>
  );
}

function Globe() {
  return (
    <g transform="translate(456 147) rotate(-17)" fill="none" strokeWidth=".8" opacity=".27">
      <circle r="122" />
      {[.19, .38, .56, .72, .86, .96].map(k => (
        <ellipse key={k} rx={122 * k} ry="122" />
      ))}
      {[-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5].map(k => {
        const y = 23 * k;
        const x = Math.sqrt(122 ** 2 - y ** 2);
        return <path key={k} d={`M${-x} ${y}q${x} ${.42 * x} ${2 * x} 0`} />;
      })}
      <ellipse rx="168" ry="64" transform="rotate(-16)" strokeDasharray="4 4" />
    </g>
  );
}

function Curves() {
  return (
    <g fill="none">
      <g opacity=".25" strokeWidth=".8">
        {Array.from({ length: 14 }, (_, i) => (
          <path key={i} d={`M4 ${267 - i * 6} C104 ${265 - i * 8} 125 ${74 + i * 7} 250 ${96 + i * 8} S446 ${253 - i * 4} 639 ${64 + i * 9}`} />
        ))}
      </g>
      <path d="M18 237C109 243 135 108 237 116S451 240 630 98" strokeWidth="1.55" />
      <g stroke="var(--amber-line)">
        <path d="M7 229C93 228 116 198 161 186S268 176 360 145 482 84 619 35" strokeWidth="1.8" />
        {[[78,217],[161,186],[561,57]].map(([x,y]) => (
          <g key={x}>
            <path d={`M${x} ${y}V289`} strokeDasharray="3 4" opacity=".7" />
            <circle cx={x} cy={y} r="4" fill="var(--amber-line)" stroke="var(--bg-canvas)" />
          </g>
        ))}
      </g>
    </g>
  );
}

export function Engraving() {
  return (
    <svg className="engraving" viewBox="0 0 650 316" aria-hidden="true" stroke="currentColor" strokeLinejoin="round">
      <defs>
        <pattern id="paper-grid" width="32" height="32" patternUnits="userSpaceOnUse">
          <path d="M0 32V0H32" fill="none" strokeWidth=".7" />
          <circle r="1.6" stroke="none" fill="currentColor" />
        </pattern>
        <linearGradient id="edges">
          <stop offset="0" stopColor="white" stopOpacity="0" />
          <stop offset=".22" stopColor="white" />
          <stop offset=".87" stopColor="white" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </linearGradient>
        <mask id="fade"><path d="M0 0H650V316H0Z" fill="url(#edges)" stroke="none" /></mask>
      </defs>
      <Architecture />
      <g mask="url(#fade)">
        <path d="M0 26H650V295H0Z" fill="url(#paper-grid)" opacity=".22" stroke="none" />
        <Globe />
        <Curves />
        <g strokeWidth=".8">
          <path d="M32 290H647M91 294H586M158 299H503M116 302H457M242 305H509" />
          <path d="M149 287H619L570 278H231Z" fill="url(#etch)" />
          <g transform="translate(182 116)" fill="var(--bg-canvas)">
            <path d="M130-61 315-38 364 20V157H259V0Z" />
            <path d="M130-61 311-37 365 19 259 0Z" fill="url(#etch)" />
            <path d="M131-61 266-2 366 20 315-38Z" fill="url(#shade)" />
            <path d="M259 131 364 154V157H259Z" fill="url(#etch)" />
            <path d="M259 136 364 157H259Z" fill="url(#shade)" />
            <path d="M259 142 344 157M259 148 327 157M259 153 306 157" fill="none" />
            <use href="#side" transform="matrix(.68 .14 0 .86 259 0)" />
            <use href="#portico" />
            <path d="M-5 157h372v6H-5zm-3 6h380v4H-8zm-7 4h392v4H-15zm-6 4h403v4H-21z" />
            <path d="M-4 160h371M-8 165h380M-15 169h392M-21 173h403" />
            <path d="M259 157h108v6h5v4h5v4h5v4H282Z" fill="url(#shade)" />
          </g>
        </g>
      </g>
    </svg>
  );
}
