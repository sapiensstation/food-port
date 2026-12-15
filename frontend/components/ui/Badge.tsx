interface BadgeProps {
  label: string;
  color?: string;
  className?: string;
}

export default function Badge({ label, color, className = '' }: BadgeProps) {
  return (
    <span
      className={`inline-flex items-center px-2.5 py-1 rounded-none text-[11px] font-mono font-semibold uppercase tracking-[0.12em] ${className}`}
      style={color ? { backgroundColor: `${color}1A`, color, border: `1px solid ${color}59` } : undefined}
    >
      {label}
    </span>
  );
}
