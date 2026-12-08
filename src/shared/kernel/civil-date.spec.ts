import { civilDateInSaoPaulo } from '@/shared/kernel/civil-date';

describe('civilDateInSaoPaulo', () => {
  it.each([
    ['2026-11-01T01:00:00.000Z', '2026-10-31'],
    ['2026-10-31T15:00:00.000Z', '2026-10-31'],
    ['2026-11-01T03:00:00.000Z', '2026-11-01'],
    ['2027-01-01T02:59:59.999Z', '2026-12-31'],
  ])(
    '[C1] reads the instant %s as the Sao Paulo civil date %s',
    (instant, expected) => {
      expect(civilDateInSaoPaulo(instant)).toBe(expected);
    },
  );

  it('[C1] gives the same civil date for a Date and for the ISO string of the same instant', () => {
    const instant = '2026-11-01T01:00:00.000Z';

    expect([
      civilDateInSaoPaulo(new Date(instant)),
      civilDateInSaoPaulo(instant),
    ]).toStrictEqual(['2026-10-31', '2026-10-31']);
  });

  it.each([
    ['a malformed string', 'not-a-date'],
    ['an invalid Date', new Date(NaN)],
    ['an empty string', ''],
  ])('[C1] throws for %s and returns no date', (_label, instant) => {
    expect(() => civilDateInSaoPaulo(instant)).toThrow();
  });

  it('[C1] builds the Sao Paulo formatter once when the module loads and reuses it on every call', async () => {
    const formatter = jest.spyOn(Intl, 'DateTimeFormat');
    try {
      await jest.isolateModulesAsync(async () => {
        const isolated = await import('@/shared/kernel/civil-date');
        isolated.civilDateInSaoPaulo('2026-11-01T01:00:00.000Z');
        isolated.civilDateInSaoPaulo('2026-11-01T03:00:00.000Z');
      });

      expect(formatter.mock.calls).toStrictEqual([
        ['en-CA', expect.objectContaining({ timeZone: 'America/Sao_Paulo' })],
      ]);
    } finally {
      formatter.mockRestore();
    }
  });
});
