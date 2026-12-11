export function cn(...inputs: Array<string | false | null | undefined>): string {
  return inputs.filter(Boolean).join(' ');
}

export function money(n: unknown, sym = '₹'): string {
  return `${sym}${Number(n || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function compactMoney(n: unknown, sym = '₹'): string {
  return `${sym}${Math.round(Number(n || 0)).toLocaleString('en-IN')}`;
}
