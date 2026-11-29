// The product mark: a neutral "DI" monogram on the brand colour, drawn here so no artwork is borrowed.
export function BrandMark({ size = 30 }: { size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden style={{ flexShrink: 0 }}>
      <rect x="1" y="1" width="30" height="30" rx="8" fill="#045d6e" />
      <text x="16" y="21" textAnchor="middle" fontFamily="system-ui, sans-serif" fontSize="13" fontWeight="700" fill="#ffffff">
        DI
      </text>
    </svg>
  );
}
