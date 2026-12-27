import type {ReactElement} from 'react';

/** The apps there's a logo for: Tasks' sources and the apps whose links show a preview. */
export type IconSource =
  | 'local'
  | 'todoist'
  | 'reminders'
  | 'linear'
  | 'plain'
  | 'github'
  | 'notion'
  | 'gmail';

export function SourceIcon({
  source,
  size = 14,
  className = '',
}: {
  source: IconSource;
  size?: number;
  className?: string;
}): ReactElement {
  switch (source) {
    case 'local':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 16 16"
          fill="none"
          className={className}
        >
          <circle
            cx="8"
            cy="8"
            r="5.5"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <path
            d="M5.75 8.15L7.3 9.7L10.4 6.4"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'todoist':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 16 16"
          fill="none"
          className={className}
        >
          <rect
            x="1.5"
            y="1.5"
            width="13"
            height="13"
            rx="3.2"
            fill="#E44332"
          />
          <path
            d="M4.2 6.2L6.8 7.7L11.8 4.9M4.2 9.1L6.8 10.6L11.8 7.8"
            stroke="#fff"
            strokeWidth="1.35"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'linear':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 16 16"
          fill="none"
          className={className}
        >
          <circle cx="8" cy="8" r="6.2" fill="#5E6AD2" />
          <path
            d="M3.9 9.7L6.3 12.1M4.6 7.3L8.7 11.4M6.5 5.4L10.6 9.5"
            stroke="#fff"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'plain':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 16 16"
          fill="none"
          className={className}
        >
          <rect
            x="1.5"
            y="1.5"
            width="13"
            height="13"
            rx="3.2"
            stroke="var(--color-success-ink)"
            strokeWidth="1.4"
            fill="color-mix(in srgb, var(--color-success-ink) 14%, transparent)"
          />
          <path
            d="M5.75 11.4V4.8h2.55a2.1 2.1 0 0 1 0 4.2H5.75"
            stroke="var(--color-success-ink)"
            strokeWidth="1.55"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'reminders':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 16 16"
          fill="none"
          className={className}
        >
          <rect
            x="1.5"
            y="1.5"
            width="13"
            height="13"
            rx="3.2"
            fill="#2563EB"
          />
          <circle cx="5" cy="5.5" r="1" fill="#fff" />
          <path
            d="M7.4 5.5H11.8"
            stroke="#fff"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
          <circle cx="5" cy="8.2" r="1" fill="#93C5FD" />
          <path
            d="M7.4 8.2H11.8"
            stroke="#fff"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
          <circle cx="5" cy="10.9" r="1" fill="#FDE047" />
          <path
            d="M7.4 10.9H11.8"
            stroke="#fff"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'github':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 16 16"
          fill="currentColor"
          className={className}
        >
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M8 1.5a6.5 6.5 0 0 0-2.05 12.67c.32.06.44-.14.44-.31v-1.1c-1.81.4-2.19-.87-2.19-.87-.3-.75-.72-.95-.72-.95-.6-.41.04-.4.04-.4.66.05 1 .68 1 .68.58 1 1.54.71 1.91.54.06-.42.23-.71.42-.87-1.45-.16-2.97-.72-2.97-3.22 0-.71.25-1.29.67-1.75-.07-.16-.29-.83.06-1.73 0 0 .55-.18 1.8.67a6.2 6.2 0 0 1 3.26 0c1.25-.85 1.8-.67 1.8-.67.35.9.13 1.57.06 1.73.42.46.67 1.04.67 1.75 0 2.51-1.52 3.06-2.98 3.22.24.2.45.6.45 1.21v1.79c0 .17.12.37.44.31A6.5 6.5 0 0 0 8 1.5Z"
          />
        </svg>
      );
    case 'notion':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 16 16"
          fill="none"
          className={className}
        >
          <rect
            x="2"
            y="2"
            width="12"
            height="12"
            rx="2.5"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <path
            d="M5.5 11V5.2L10.5 11V5.2"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'gmail':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 16 16"
          fill="none"
          className={className}
        >
          <rect
            x="1.75"
            y="3"
            width="12.5"
            height="10"
            rx="2"
            stroke="#EA4335"
            strokeWidth="1.35"
          />
          <path
            d="M2.5 4.2L8 8.6L13.5 4.2"
            stroke="#EA4335"
            strokeWidth="1.35"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
  }
}
