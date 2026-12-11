import React from 'react';
import { UtensilsCrossed } from 'lucide-react';

export function BrandCrest({ className = 'w-9 h-9' }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
      <rect x="4" y="4" width="40" height="40" rx="12" fill="rgba(229, 193, 120, 0.08)" stroke="rgba(229, 193, 120, 0.45)" strokeWidth="1.4" />
      <path d="M24 10L34 24L24 38L14 24L24 10Z" stroke="#E5C178" strokeWidth="1.4" />
      <path d="M24 16C26.8 19.8 28.5 22.6 28.5 25.2C28.5 27.9 26.5 30 24 30C21.5 30 19.5 27.9 19.5 25.2C19.5 23.1 20.6 21.1 22.2 19.1C22.4 20.7 23.2 21.7 24 22.2C24.2 20 24 17.8 24 16Z" fill="#E5C178" />
    </svg>
  );
}

export function GoldDivider({ className = '' }: { className?: string }) {
  return (
    <div className={`flex items-center gap-3 ${className}`} aria-hidden="true">
      <div className="h-px flex-1 bg-gradient-to-r from-transparent via-[#E5C178]/30 to-[#E5C178]/50" />
      <svg viewBox="0 0 16 16" className="w-3 h-3 text-[#E5C178]/70 shrink-0" fill="none">
        <path d="M8 1L10.5 5.5L15 8L10.5 10.5L8 15L5.5 10.5L1 8L5.5 5.5L8 1Z" stroke="currentColor" strokeWidth="1.2" />
      </svg>
      <div className="h-px flex-1 bg-gradient-to-l from-transparent via-[#E5C178]/30 to-[#E5C178]/50" />
    </div>
  );
}

export function DietaryMark({ type }: { type?: string }) {
  const isNonVeg = type === 'non_veg' || type === 'egg';
  const stroke = type === 'non_veg' ? 'border-rose-400 text-rose-400' : type === 'egg' ? 'border-amber-400 text-amber-400' : 'border-emerald-400 text-emerald-400';
  const fill = type === 'non_veg' ? 'bg-rose-400' : type === 'egg' ? 'bg-amber-400' : 'bg-emerald-400';
  const label = type === 'non_veg' ? 'Non-Veg' : type === 'egg' ? 'Egg' : type === 'vegan' ? 'Vegan' : 'Veg';

  return (
    <span className="inline-flex items-center gap-1.5" title={label}>
      <span className={`inline-flex items-center justify-center w-3.5 h-3.5 rounded-[3px] border ${stroke}`}>
        {isNonVeg ? (
          <svg viewBox="0 0 10 10" className="w-2 h-2" fill="currentColor" aria-hidden="true">
            <polygon points="5,1.5 9,8.5 1,8.5" />
          </svg>
        ) : (
          <span className={`w-1.5 h-1.5 rounded-full ${fill}`} />
        )}
      </span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

export function EmptyStateArt({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-12 px-6 text-center border border-dashed border-[#E5C178]/20 rounded-2xl bg-[#0B0E12]/50">
      <div className="w-12 h-12 rounded-2xl border border-[#E5C178]/25 bg-[#E5C178]/10 flex items-center justify-center text-[#E5C178] mb-3">
        <UtensilsCrossed className="w-5 h-5" strokeWidth={1.6} />
      </div>
      <p className="font-display text-base font-bold text-[#FBF9F4] tracking-tight">{title}</p>
      <p className="text-sm text-[#9CA3AF] mt-1 max-w-sm">{subtitle}</p>
    </div>
  );
}
