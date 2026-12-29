/** The knight of the app icon (build/icon.svg) without its tile: text colour, with the amber line. */
export default function Knight(): React.JSX.Element {
  return (
    <svg className="knight" viewBox="96 52 324 392" aria-hidden="true">
      <path
        fill="currentColor"
        d="M160 376C160 312 236 290 246 232C224 252 196 258 172 260C160 280 134 282 120 262C106 242 114 222 128 204C146 180 158 164 164 142C168 124 178 110 192 100L190 58C212 66 230 80 242 98C338 100 398 176 398 288C398 322 394 350 388 376Z"
      />
      <circle cx="204" cy="158" r="13" fill="var(--panel)" />
      <rect x="136" y="392" width="276" height="46" rx="18" fill="#e0a458" />
      <path
        fill="none"
        stroke="#e0a458"
        strokeWidth="24"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M232 338L276 292L306 316L352 236"
      />
    </svg>
  )
}
