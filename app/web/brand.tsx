export function Brand({ name = false, tight = false }: { name?: boolean; tight?: boolean }) {
  return <span className="brand">
    <svg viewBox={tight ? '6 2 32 32' : '0 0 40 40'} width="34" height="34" aria-hidden="true">
      <path fill="var(--brand-mark, #d9dde3)" d="M25 7H15L7 15v10l8 8h10l8-8v-6H21v5h6l-4 4h-6l-5-5v-6l5-5h7z" />
      <path fill="#7aa7ed" d="m30 3 7 7-7 7-3.5-3.5L30 10l-3.5-3.5z" />
    </svg>
    {name && <strong>Game Sparker</strong>}
  </span>;
}
