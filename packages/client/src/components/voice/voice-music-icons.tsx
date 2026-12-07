import type { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement>;

/**
 * Custom full-frame vector icons for Voice Music Player transport controls.
 * Coordinates span nearly edge-to-edge in the 24x24 viewBox so each glyph
 * fills its button outline cleanly at any container size.
 */
export function ShuffleIcon({ className = 'h-full w-full', ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path d="M2 17.5h4.8c2.4 0 3.8-1.8 5.2-5.5 1.4-3.7 2.8-5.5 5.2-5.5H21" />
      <path d="M17.8 3.2L21.5 6.5l-3.7 3.3" />
      <path d="M2 6.5h4.8c2.4 0 3.8 1.8 5.2 5.5 1.4 3.7 2.8 5.5 5.2 5.5H21" />
      <path d="M17.8 14.2L21.5 17.5l-3.7 3.3" />
    </svg>
  );
}

export function PreviousIcon({ className = 'h-full w-full', ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <rect x="2.2" y="3.5" width="3.4" height="17" rx="1.7" />
      <path d="M21.4 4.8c0-.95-1.05-1.52-1.85-1.01L8.15 10.99a1.2 1.2 0 0 0 0 2.02l11.4 7.2c.8.51 1.85-.06 1.85-1.01V4.8Z" />
    </svg>
  );
}

export function PlayIcon({ className = 'h-full w-full', ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path d="M5 3.9c0-.96 1.05-1.54 1.86-1.04l13.2 8.1a1.22 1.22 0 0 1 0 2.08l-13.2 8.1C6.05 21.64 5 21.06 5 20.1V3.9Z" />
    </svg>
  );
}

export function PauseIcon({ className = 'h-full w-full', ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <rect x="4" y="3" width="5.8" height="18" rx="2" />
      <rect x="14.2" y="3" width="5.8" height="18" rx="2" />
    </svg>
  );
}

export function NextIcon({ className = 'h-full w-full', ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path d="M2.6 4.8c0-.95 1.05-1.52 1.85-1.01l11.4 7.2a1.2 1.2 0 0 1 0 2.02l-11.4 7.2c-.8.51-1.85-.06-1.85-1.01V4.8Z" />
      <rect x="18.4" y="3.5" width="3.4" height="17" rx="1.7" />
    </svg>
  );
}

export function StopIcon({ className = 'h-full w-full', ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <rect x="3" y="3" width="18" height="18" rx="3.4" />
    </svg>
  );
}
