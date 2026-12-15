'use client';
import { forwardRef } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
}

/**
 * Ninive theme buttons.
 * Square corners, no shadows, uppercase tracked Poppins labels.
 * `secondary` is Ninive's signature ruled-underline link rather than a boxed button.
 * Gold is never used as a button fill — white on gold is 1.94:1.
 */
const variantClasses: Record<Variant, string> = {
  primary:
    'bg-brand-orange text-white hover:bg-brand-primary-hover border border-brand-orange hover:border-brand-primary-hover',
  secondary:
    'bg-transparent text-brand-white border-b border-brand-white hover:opacity-65 rounded-none',
  ghost:
    'bg-transparent text-brand-chrome hover:text-brand-white hover:bg-brand-steel border border-transparent',
  danger:
    'bg-brand-oxblood text-white hover:bg-[#5E1515] border border-brand-oxblood hover:border-[#5E1515]',
};

const sizeClasses: Record<Size, string> = {
  sm: 'px-4 py-2 text-[11px] tracking-[0.12em]',
  md: 'px-6 py-3 text-xs tracking-[0.14em]',
  lg: 'px-8 py-4 text-sm tracking-[0.14em]',
};

const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    { variant = 'primary', size = 'md', loading, disabled, className = '', children, ...rest },
    ref,
  ) => (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={`
        inline-flex items-center justify-center gap-2
        font-mono font-semibold uppercase
        transition-colors duration-300 ease cursor-pointer select-none
        disabled:opacity-50 disabled:cursor-not-allowed
        ${variantClasses[variant]} ${sizeClasses[size]} ${className}
      `}
      {...rest}
    >
      {loading && (
        <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none">
          <circle
            className="opacity-25"
            cx="12"
            cy="12"
            r="10"
            stroke="currentColor"
            strokeWidth="4"
          />
          <path
            className="opacity-75"
            fill="currentColor"
            d="M4 12a8 8 0 018-8v8H4z"
          />
        </svg>
      )}
      {children}
    </button>
  ),
);

Button.displayName = 'Button';
export default Button;
