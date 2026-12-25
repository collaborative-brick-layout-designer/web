/** An on/off switch as Settings has them. */
export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  // The button is the tap target (44 px tall on touch screens); the track
  // inside keeps its pill shape at any button height.
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="group inline-flex shrink-0 items-center justify-center rounded-full"
    >
      <span
        aria-hidden
        data-testid="switch-track"
        className={`relative block h-8 w-14 rounded-full transition-colors group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-accent ${checked ? 'bg-accent' : 'bg-border'}`}
      >
        <span className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-[left] ${checked ? 'left-7' : 'left-1'}`} />
      </span>
    </button>
  );
}
