interface FrameForgeLogoProps {
  compact?: boolean;
  className?: string;
}

export function FrameForgeLogo({ compact = false, className = '' }: FrameForgeLogoProps) {
  return (
    <span className={`inline-flex items-center gap-2.5 select-none ${className}`}>
      <svg
        width={compact ? 24 : 28}
        height={compact ? 24 : 28}
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <defs>
          <linearGradient id="ff-logo-grad" x1="3" y1="4" x2="29" y2="28" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#3B82F6" />
            <stop offset="100%" stopColor="#8B5CF6" />
          </linearGradient>
        </defs>
        <rect
          x="2.5"
          y="4.5"
          width="27"
          height="23"
          rx="5.5"
          fill="#0B1120"
          stroke="url(#ff-logo-grad)"
          strokeWidth="2"
        />
        <path
          d="M8.5 10.5H17.5M8.5 16H14.5M8.5 21.5H11.5"
          stroke="#93C5FD"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <path
          d="M19.5 12.2L25 16L19.5 19.8V12.2Z"
          fill="url(#ff-logo-grad)"
        />
        <circle cx="24" cy="9" r="1.5" fill="#8B5CF6" />
      </svg>
      <span className="font-semibold tracking-tight text-[#F8FAFC] whitespace-nowrap">
        FrameForge
      </span>
    </span>
  );
}
