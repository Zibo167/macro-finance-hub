import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, RotateCcw } from "lucide-react";

export function signed(value: number, digits = 2) {
  const rounded = Number(value.toFixed(digits));
  return (rounded > 0 ? "+" : "") + rounded.toFixed(digits);
}

export const percent = (rate: number, digits = 2) => (100 * rate).toFixed(digits) + "%";

export function LabHeading({ title, href, reading }: { title: string; href: string; reading: string }) {
  return (
    <div className="section-heading lab-heading">
      <h2>{title}</h2>
      <Link href={href}>研读<span> · {reading}</span><ArrowRight size={15} strokeWidth={1.65} /></Link>
    </div>
  );
}

export function ResetButton({ onClick, label = "重置" }: { onClick: () => void; label?: string }) {
  return <button className="reset-lab" type="button" onClick={onClick}>
    <RotateCcw size={14} strokeWidth={1.65} /> {label}
  </button>;
}

export function Slider({ label, min, max, step, value, display, onChange }: {
  label: string; min: number; max: number; step: number; value: number;
  display: string; onChange: (value: number) => void;
}) {
  return (
    <label className="lab-range">
      <span>{label}</span><strong>{display}</strong>
      <input aria-label={label} aria-valuetext={display} type="range" min={min} max={max} step={step}
        value={value} onChange={event => onChange(event.target.valueAsNumber)}
        style={{ backgroundSize: `${100 * (value - min) / (max - min)}% 4px, 100% 4px` }} />
    </label>
  );
}

export function Stat({ label, value, unit, note, tone }: {
  label: string; value: string; unit?: string; note: ReactNode; tone?: "positive" | "negative";
}) {
  return (
    <div className="lab-stat tabular-nums">
      <dt>{label}</dt>
      <dd data-tone={tone}><strong>{value}</strong>{unit && <small>{unit}</small>}</dd>
      <dd>{note}</dd>
    </div>
  );
}
