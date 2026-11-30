import { DEFAULT_FINITE_PRESET } from './finite-canvas-presets';

/** Proportional outlines distinguish wide, tall and square sizes at a glance.
 * Decorative only: the adjacent text remains the accessible option label. */
export function FiniteCanvasPresetLabel({ option }: { option: { id: string; label: string } }) {
  const [width, height] = option.id === DEFAULT_FINITE_PRESET
    ? [210, 297]
    : option.label.split(':').map(Number);
  const valid = width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height);
  const scale = valid ? 13 / Math.max(width, height) : 1;
  const w = valid ? width * scale : 10;
  const h = valid ? height * scale : 13;

  return (
    <span className="inline-flex items-center gap-2">
      <svg aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x={(16 - w) / 2} y={(16 - h) / 2} width={w} height={h} rx="1" />
      </svg>
      <span>{option.label}</span>
    </span>
  );
}
