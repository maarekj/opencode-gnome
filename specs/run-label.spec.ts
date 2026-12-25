// Heure de début et durée affichées sur les outils (#201).
import { fmtRun } from '../src/shared/format.ts';

const at = (day: number, h: number, m: number): number => new Date(2026, 11, day, h, m).getTime();

describe('fmtRun', () => {
  const now = new Date(2026, 11, 25, 15, 0).getTime();

  it("aujourd'hui : heure seule ; autre jour : avec la date", () => {
    expect(fmtRun(at(25, 14, 32), 65_000, now)).toBe('14:32 · 1 min 05 s');
    expect(fmtRun(at(24, 9, 5), 13_000, now)).toBe('hier 09:05 · 13 s');
    expect(fmtRun(at(12, 9, 5), undefined, now)).toBe('12 déc. 09:05');
  });

  it('parties inconnues absentes', () => {
    expect(fmtRun(0, 13_000, now)).toBe('13 s');
    expect(fmtRun(0, undefined, now)).toBe('');
  });
});
