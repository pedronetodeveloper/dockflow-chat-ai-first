'use client';

interface DocFlowLogoProps {
  className?: string;
  strokeWidth?: number;
}

export function DocFlowLogo({ className = 'w-8 h-5', strokeWidth = 5.5 }: DocFlowLogoProps) {
  return (
    <svg
      viewBox="0 0 64 32"
      fill="none"
      className={className}
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path
        d="M16 6C10.4772 6 6 10.4772 6 16C6 21.5228 10.4772 26 16 26C22.5 26 26.5 19.5 32 16C37.5 12.5 41.5 6 48 6C53.5228 6 58 10.4772 58 16C58 21.5228 53.5228 26 48 26C41.5 26 37.5 19.5 32 16C26.5 12.5 22.5 6 16 6Z"
        stroke="#1d63ed"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
