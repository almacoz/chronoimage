import { describe, expect, it } from 'vitest';
import { bytes, int, ms, NA, range, shortHash, usd } from './format.js';

describe('format', () => {
  it('shows n/a for every missing value instead of a number', () => {
    for (const f of [ms, bytes, int, usd]) {
      expect(f(null)).toBe(NA);
      expect(f(undefined)).toBe(NA);
      expect(f(Number.NaN)).toBe(NA);
    }
  });

  it('formats measured values without rounding them away', () => {
    expect(ms(2.35, 2)).toBe('2.35 ms');
    expect(ms(479.04)).toBe('479.0 ms');
    expect(ms(1044.65)).toBe('1.04 s');
    expect(bytes(4096)).toBe('4.0 KiB');
    expect(bytes(1_097_728)).toBe('1.05 MiB');
    expect(bytes(512)).toBe('512 B');
    expect(int(2048)).toBe('2,048');
    expect(usd(0.00037043)).toBe('$0.000370');
    expect(usd(0)).toBe('$0');
    expect(range(1.8, 8.3, v => ms(v, 2))).toBe('1.80 ms – 8.30 ms');
    expect(shortHash('8bc4dab7ee6c4eff183ad987e426d4f0e24a8c6b8689dcf27a5714d35e4e7be7')).toBe('8bc4dab7…7be7');
  });
});
