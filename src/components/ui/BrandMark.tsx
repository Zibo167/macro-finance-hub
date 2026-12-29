const pillars = "M2 34V12L9 8v26zm10 0V15l7 4v15zm10 0V16l7-4v22zm10 0V10l6-3.5V34z";
const roof = "M12 6.2 19.8 11 35 2l3 1.6-18.2 11L12 10z";

export function BrandMark() {
  return (
    <svg width="39" height="39" viewBox="0 0 40 40" aria-hidden="true">
      <path fill="currentColor" d={pillars} />
      <path fill="var(--amber-line)" d={roof} />
    </svg>
  );
}

export const siteIcon = "data:image/svg+xml," + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><path fill="#1E3A8A" d="${pillars}"/><path fill="#D97706" d="${roof}"/></svg>`,
);
