import { CURRENCY_PATTERN } from '@plan/config';

/**
 * Minor-unit digits of ISO 4217 currencies (AP2_DINERO_MODELO): how many decimals an amount of
 * that currency may have. CLP has none (150000), USD two (1200.50), KWD three. A valid code that
 * is not listed uses DEFAULT_MINOR_DIGITS (2), the most common case.
 */
export const DEFAULT_MINOR_DIGITS = 2;

export const CURRENCY_MINOR_DIGITS: Readonly<Record<string, number>> = {
  // No minor unit
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  UYI: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  // Two decimals (listed for clarity; also the default)
  ARS: 2,
  AUD: 2,
  BOB: 2,
  BRL: 2,
  CAD: 2,
  CHF: 2,
  CNY: 2,
  COP: 2,
  CRC: 2,
  CZK: 2,
  DKK: 2,
  DOP: 2,
  EUR: 2,
  GBP: 2,
  GTQ: 2,
  HKD: 2,
  HNL: 2,
  HUF: 2,
  ILS: 2,
  INR: 2,
  MXN: 2,
  NIO: 2,
  NOK: 2,
  NZD: 2,
  PAB: 2,
  PEN: 2,
  PHP: 2,
  PLN: 2,
  RON: 2,
  SEK: 2,
  SGD: 2,
  THB: 2,
  TRY: 2,
  TWD: 2,
  USD: 2,
  UYU: 2,
  VES: 2,
  ZAR: 2,
  // Three decimals
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
  // Four decimals (units of account)
  CLF: 4,
  UYW: 4,
};

/** «CLP», «USD»…: three uppercase letters */
export function isCurrencyCode(code: unknown): code is string {
  return typeof code === 'string' && CURRENCY_PATTERN.test(code);
}

/** Decimals an amount of the currency may have (DEFAULT_MINOR_DIGITS for a valid code that is not listed) */
export function getCurrencyMinorDigits(code: string): number {
  return CURRENCY_MINOR_DIGITS[code] ?? DEFAULT_MINOR_DIGITS;
}
