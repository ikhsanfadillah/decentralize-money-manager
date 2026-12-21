import { useId, type SVGProps } from "react";

export default function Logo(props: SVGProps<SVGSVGElement>) {
  const id = useId().replace(/:/g, "");

  return (
    <svg
      viewBox="26 -17 660 660"
      width={48}
      height={48}
      fill="currentColor"
      role="img"
      aria-label="Logo"
      {...props}
    >
    <defs>
      <linearGradient id={`${id}-page`} gradientUnits="userSpaceOnUse" x1="0" y1="150" x2="0" y2="574">
        <stop offset="0" stopColor="#fff"/>
        <stop offset=".3" stopColor="#ddd"/>
        <stop offset=".72" stopColor="#888"/>
        <stop offset="1" stopColor="#b4b4b4"/>
      </linearGradient>
      <linearGradient id={`${id}-wave`} gradientUnits="userSpaceOnUse" x1="190" y1="340" x2="70" y2="565">
        <stop offset="0" stopColor="#777"/>
        <stop offset="1" stopColor="#e6e6e6"/>
      </linearGradient>
      <radialGradient id={`${id}-spine`}>
        <stop offset=".2" stopColor="#b0b0b0"/>
        <stop offset="1" stopColor="#b0b0b0" stopOpacity="0"/>
      </radialGradient>
      <linearGradient id={`${id}-bar`} x1="0" y1="0" x2="0" y2="1">
        <stop offset=".45" stopColor="#000"/>
        <stop offset="1" stopColor="#000" stopOpacity="0"/>
      </linearGradient>
      <mask id={`${id}-mask`} maskUnits="userSpaceOnUse" x="0" y="0" width="704" height="640">
        <rect width="704" height="640" fill="#fff"/>
        <rect x="362" width="342" height="640" fill={`url(#${id}-page)`}/>
        <path fill={`url(#${id}-wave)`} d="M0 340H37C55 329 76 324 98 324C128 324 153 334 182 352C240 390 300 452 366 511C385 528 390 550 390 600H0Z"/>
        <ellipse cx="388" cy="568" rx="66" ry="62" fill={`url(#${id}-spine)`}/>
        <g fill={`url(#${id}-bar)`}>
          <path d="M372 530V347.5a30.5 30.5 0 0 1 61 0V530Z"/>
          <path d="M460 518V275a31 31 0 0 1 62 0V518Z"/>
          <path d="M549 478V192a31 31 0 0 1 62 0V478Z"/>
        </g>
      </mask>
    </defs>
    <path mask={`url(#${id}-mask)`} d="M37 143C37 104 78 73 125 73C147 73 167 77 187 88L308 154C338 171 355 193 362 226C369 194 387 172 417 155L595 60C607 54 617 52 628 52C655 53 675 73 675 100V398C675 423 663 436 643 449L455 560C438 570 422 574 405 574C389 574 376 570 362 561L283 505C272 497 263 495 253 495C244 495 236 497 228 501L112 561C102 566 92 569 82 569C57 569 37 548 37 522Z"/>
    </svg>
  );
}