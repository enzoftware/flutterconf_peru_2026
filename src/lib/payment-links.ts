import { renderSVG } from 'uqr';

interface PaymentLinksInput {
  payment_url?: string | null;
  bank_deeplinks?: Record<string, string | null> | null;
}

export const PAYMENT_BANKS = [
  { id: 'yape', label: 'Yape', mode: 'qr' },
  { id: 'bcp', label: 'BCP', mode: 'qr' },
  { id: 'interbank', label: 'Interbank', mode: 'qr' },
  { id: 'bbva', label: 'BBVA', mode: 'steps' },
  { id: 'scotiabank', label: 'Scotiabank', mode: 'steps' },
] as const;

export interface PaymentOption {
  id: (typeof PAYMENT_BANKS)[number]['id'];
  label: string;
  mode: 'qr' | 'steps';
  url: string | null;
}

function https(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

/** QR banks need their provider link; BBVA and Scotiabank use guided payment by service code. */
export function paymentOptions(order: PaymentLinksInput): PaymentOption[] {
  return PAYMENT_BANKS.flatMap((bank) => {
    const url = https(order.bank_deeplinks?.[bank.id]);
    const byCode = bank.mode === 'steps' && order.bank_deeplinks?.[bank.id] === null;
    return url || byCode ? [{ ...bank, url }] : [];
  });
}

/** Background status checks keep the bank the buyer chose. */
export function selectedPaymentOption(options: readonly PaymentOption[], selectedId: string | null): PaymentOption | null {
  return options.find((option) => option.id === selectedId) ?? options[0] ?? null;
}

/** Encode on-device: no payment link is sent to a third-party QR service. */
export function paymentQR(url: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(renderSVG(url, { ecc: 'M', border: 4, pixelSize: 6 }))}`;
}
