import { useRef } from 'react';
import { cn } from '@/lib/cn';
import { hsToRgb } from '@/lib/lightColor';

/**
 * Hue around the rim (red at twelve o'clock, clockwise), saturation from the
 * white center outwards. Reports every drag position through `onChange` and
 * the released one through `onCommit`.
 */
export function ColorWheel({
  hue,
  saturation,
  label,
  disabled = false,
  onChange,
  onCommit,
  onCancel,
  className,
}: {
  hue: number;
  saturation: number;
  label: string;
  disabled?: boolean;
  onChange: (hue: number, saturation: number) => void;
  onCommit?: () => void;
  onCancel?: () => void;
  className?: string;
}) {
  const wheel = useRef<HTMLDivElement>(null);
  const dragging = useRef<number | null>(null);
  const pick = (clientX: number, clientY: number) => {
    const bounds = wheel.current?.getBoundingClientRect();
    if (!bounds?.width) return;
    const dx = clientX - bounds.left - bounds.width / 2;
    const dy = clientY - bounds.top - bounds.height / 2;
    onChange(
      ((Math.atan2(dy, dx) * 180) / Math.PI + 450) % 360,
      Math.min(1, Math.hypot(dx, dy) / (bounds.width / 2)),
    );
  };
  const angle = ((hue - 90) * Math.PI) / 180;
  const radius = Math.max(0, Math.min(1, saturation)) * 50;
  return (
    <div
      ref={wheel}
      role="slider"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={360}
      aria-valuenow={Math.round(hue)}
      aria-valuetext={`Hue ${Math.round(hue)} degrees, saturation ${Math.round(saturation * 100)} percent`}
      aria-disabled={disabled}
      tabIndex={disabled ? -1 : 0}
      data-color-wheel
      className={cn(
        'relative aspect-square w-full max-w-60 touch-none select-none rounded-full border border-border outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
        disabled ? 'opacity-50' : 'cursor-crosshair',
        className,
      )}
      style={{
        background:
          'radial-gradient(circle closest-side, #fff 0%, transparent 100%), conic-gradient(from 0deg, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)',
      }}
      onPointerDown={(event) => {
        if (disabled || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        dragging.current = event.pointerId;
        pick(event.clientX, event.clientY);
      }}
      onPointerMove={(event) => {
        if (dragging.current === event.pointerId)
          pick(event.clientX, event.clientY);
      }}
      onPointerUp={(event) => {
        if (dragging.current !== event.pointerId) return;
        dragging.current = null;
        onCommit?.();
      }}
      onPointerCancel={(event) => {
        if (dragging.current !== event.pointerId) return;
        dragging.current = null;
        onCancel?.();
      }}
      onKeyDown={(event) => {
        if (disabled) return;
        const step = event.shiftKey ? 3 : 1;
        let nextHue = hue;
        let nextSaturation = saturation;
        if (event.key === 'ArrowRight') nextHue += 5 * step;
        else if (event.key === 'ArrowLeft') nextHue -= 5 * step;
        else if (event.key === 'ArrowUp') nextSaturation += 0.05 * step;
        else if (event.key === 'ArrowDown') nextSaturation -= 0.05 * step;
        else return;
        event.preventDefault();
        onChange(
          (nextHue + 360) % 360,
          Math.max(0, Math.min(1, nextSaturation)),
        );
        onCommit?.();
      }}
    >
      <span
        data-color-wheel-thumb
        className="pointer-events-none absolute size-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white shadow-[0_0_0_1px_rgb(0_0_0/0.4),0_1px_4px_rgb(0_0_0/0.4)]"
        style={{
          left: `${50 + Math.cos(angle) * radius}%`,
          top: `${50 + Math.sin(angle) * radius}%`,
          background: `rgb(${hsToRgb(hue, saturation).join(' ')})`,
        }}
      />
    </div>
  );
}
