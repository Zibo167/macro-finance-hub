export function numberText(value: number | null, digits = 2, signed = false) {
  if (value === null) return "—";
  const fixed = value.toFixed(digits);
  if (Number(fixed) === 0) return (0).toFixed(digits);
  return (signed && value > 0 ? "+" : "") + fixed.replace("-", "−");
}

export function ratioText(value: number | null) {
  return value === null ? "—" : numberText(value * 100, 1) + "%";
}
