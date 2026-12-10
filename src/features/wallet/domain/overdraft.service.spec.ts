import {
  addDays,
  listDays,
  OverdraftDay,
  overdraftInterest,
  overdraftIof,
} from './overdraft.service';

const LAW_IOF = { periodicRate: 0.000082, fixedRate: 0.0038 };

// Every day but the one of the last charge counts the whole balance owed.
function owing(...owed: number[]): OverdraftDay[] {
  return owed.map((value) => ({ owed: value, counted: value }));
}

describe('overdraft.service', () => {
  describe('overdraftInterest', () => {
    it('[JCE-01] compounds each day by (1 + monthlyRate)^(1/30), without IOF: 500 owed for 30 days at 8% a month accrue 40.00', () => {
      expect(
        overdraftInterest(owing(...Array<number>(30).fill(500)), 0.08),
      ).toBe(40);
    });

    it('[JCE-01] reference case: 1000 owed for 15 days at 10% a month accrue 48.81, and no day counted accrues 0', () => {
      expect(
        overdraftInterest(owing(...Array<number>(15).fill(1000)), 0.1),
      ).toBe(48.81);
      expect(overdraftInterest([], 0.1)).toBe(0);
    });

    it('[JCE-01] [T2-M4] counts only the rise past the base on the day of the last charge: 300 drawn on Dec 7 after the charge that left 443.13 accrue 0.77 that day', () => {
      expect(overdraftInterest([{ owed: 743.13, counted: 300 }], 0.08)).toBe(
        0.77,
      );
    });
  });

  describe('overdraftIof', () => {
    it('[JCE-02] charges the periodic rate on each day owed and the fixed rate on the rise from base 0: 500 owed for 30 days give 1.23 + 1.90 = 3.13, and no day counted gives 0', () => {
      expect(
        overdraftIof(owing(...Array<number>(30).fill(500)), LAW_IOF, 0),
      ).toBe(3.13);
      expect(overdraftIof([], LAW_IOF, 0)).toBe(0);
    });

    it('[JCE-02] charges the fixed rate on each daily rise: 500 owed from Nov 7 and 300 more on Nov 17, read on Dec 7, give 1.7466 + 3.04 = 4.79', () => {
      expect(
        overdraftIof(
          owing(...Array<number>(9).fill(500), ...Array<number>(21).fill(800)),
          LAW_IOF,
          0,
        ),
      ).toBe(4.79);
    });

    it('[JCE-02] measures the first day rise against the base: 443.13 owed for 1 day after a charge that left 443.13 give 0.04, without a new 0.38%', () => {
      expect(overdraftIof(owing(443.13), LAW_IOF, 443.13)).toBe(0.04);
    });

    it('[JCE-02] [T2-M9] [T2-M10] charges the day of the last charge only on the rise past the base: 300 drawn on Dec 7 after the charge that left 443.13 give 0.02 + 1.14 = 1.16 that day', () => {
      expect(
        overdraftIof([{ owed: 743.13, counted: 300 }], LAW_IOF, 443.13),
      ).toBe(1.16);
    });

    it('[JCE-02] [T2-M8] adds no rise when the balance owed falls below the base: a second credit of 50 on Dec 7, with no debit after the charge that left 443.13, leaves 393.13, and the Dec 8 reading gives 0.03', () => {
      expect(
        overdraftIof(
          [
            { owed: 393.13, counted: 0 },
            { owed: 393.13, counted: 393.13 },
          ],
          LAW_IOF,
          443.13,
        ),
      ).toBe(0.03);
    });
  });

  describe('date helpers', () => {
    it('addDays crosses a month boundary', () => {
      expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
      expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    });

    it('listDays is inclusive and empty when from > to', () => {
      expect(listDays('2026-06-10', '2026-06-12')).toEqual([
        '2026-06-10',
        '2026-06-11',
        '2026-06-12',
      ]);
      expect(listDays('2026-06-12', '2026-06-10')).toEqual([]);
    });
  });
});
