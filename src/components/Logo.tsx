/**
 * The MiniIDE mark: a dark rounded tile holding two angle brackets with a caret
 * between them. Same geometry as the app icon (tools/make_icon.py) so the
 * window, taskbar and titlebar read as one identity.
 */
export function Logo({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="miniide-tile" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#3b4a80" />
          <stop offset="100%" stopColor="#161b30" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="7.2" fill="url(#miniide-tile)" />
      <path
        d="M12.8 8.6 L7.4 16 L12.8 23.4"
        fill="none"
        stroke="#f6f8fc"
        strokeWidth="3.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M19.2 8.6 L24.6 16 L19.2 23.4"
        fill="none"
        stroke="#f6f8fc"
        strokeWidth="3.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <rect x="14.2" y="10.6" width="3.6" height="10.8" rx="1.8" fill="#ffc457" />
    </svg>
  );
}
