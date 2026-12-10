import { computeAccruedInterest } from './compute-accrued-interest';
import { Wallet } from '@/features/wallet/domain/wallet.entity';
import { WalletMovement } from '@/features/wallet/domain/wallet-movement.entity';

type RefType = 'ADJUST' | 'OVERDRAFT_INTEREST' | 'OVERDRAFT_IOF';

// Each movement carries its own createdAt, the day at the hour given: the
// charges and the credit of one capitalization share it, and a later entry of
// the same day has a later one.
function movement(
  direction: 'DEBIT' | 'CREDIT',
  amount: number,
  day: string,
  hour: string,
  refType: RefType,
) {
  const createdAt = `${day}T${hour}:00.000Z`;
  return WalletMovement.with({
    id: `${refType}-${amount}-${createdAt}`,
    userId: 'u1',
    walletId: 'w1',
    direction,
    amount,
    refType,
    refId: null,
    occurredAt: day,
    createdAt,
  });
}
const debit = (amount: number, day: string, hour: string, ref?: RefType) =>
  movement('DEBIT', amount, day, hour, ref ?? 'ADJUST');
const credit = (amount: number, day: string, hour: string) =>
  movement('CREDIT', amount, day, hour, 'ADJUST');

// The wallet at 8% a month and the IOF of the law: 0.0082% a day and 0.38%.
function accrue(
  balance: number,
  since: string,
  graceDays: number,
  movements: WalletMovement[],
  today: string,
) {
  const wallet = Wallet.with({
    id: 'w1',
    userId: 'u1',
    name: 'Itau',
    balance,
    isDefault: false,
    overdraft: { limit: 5000, monthlyRate: 0.08, graceDays, since },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: null,
    deletedAt: null,
  });
  const iofRates = { periodicRate: 0.000082, fixedRate: 0.0038 };
  return computeAccruedInterest({ wallet, movements, today, iofRates });
}

const WITHDRAWAL_OF_500_ON_NOV_7 = debit(500, '2026-11-07', '12:00');
// The credit of 100 on Dec 7 that charged 40.00 of interest and 3.13 of IOF
// over the 500 owed since Nov 7, leaving -443.13.
const PARTIAL_CREDIT_ON_DEC_7 = [
  debit(40, '2026-12-07', '10:00', 'OVERDRAFT_INTEREST'),
  debit(3.13, '2026-12-07', '10:00', 'OVERDRAFT_IOF'),
  credit(100, '2026-12-07', '10:00'),
];

describe('computeAccruedInterest', () => {
  it('[JCE-04] starts both counts on the day of the last charge when it comes after the grace and counts that day only past the base: since Jun 1, 5 grace days, charges of 25.99 and 5.03 on Jun 16, read on Jun 17, give interest 2.39 and IOF 0.08 (2.47)', () => {
    const movements = [
      debit(1000, '2026-06-01', '12:00'),
      debit(25.99, '2026-06-16', '12:00', 'OVERDRAFT_INTEREST'),
      debit(5.03, '2026-06-16', '12:00', 'OVERDRAFT_IOF'),
      credit(100, '2026-06-16', '12:00'),
    ];

    expect(
      accrue(-931.02, '2026-06-01', 5, movements, '2026-06-17'),
    ).toStrictEqual({ interest: 2.39, iof: 0.08 });
  });

  it('[JCE-04] counts the IOF from since + 1 during the grace, and no interest: 500 owed since Nov 7 with 10 grace days, read on Nov 17, give interest 0 and IOF 0.41 + 1.90 = 2.31', () => {
    const movements = [WITHDRAWAL_OF_500_ON_NOV_7];

    expect(
      accrue(-500, '2026-11-07', 10, movements, '2026-11-17'),
    ).toStrictEqual({ interest: 0, iof: 2.31 });
  });

  it('[JCE-04] keeps the interest start at since + graceDays + 1 when the last charge falls inside the grace: an IOF-only charge of 2.15 on Nov 13 with 10 grace days, read on Nov 27, gives interest 10.45 (10 days from Nov 18) and IOF 0.46', () => {
    const movements = [
      WITHDRAWAL_OF_500_ON_NOV_7,
      debit(2.15, '2026-11-13', '12:00', 'OVERDRAFT_IOF'),
      credit(100, '2026-11-13', '12:00'),
    ];

    expect(
      accrue(-402.15, '2026-11-07', 10, movements, '2026-11-27'),
    ).toStrictEqual({ interest: 10.45, iof: 0.46 });
  });

  it('[JCE-04] orders the entries of the same day by createdAt, not by the list order: a withdrawal of 300 entered after the Dec 7 charges counts only past the base of 443.13, so a credit of 50 entered after it charges 0.77 and 0.02 + 1.14 = 1.16, and a credit entered after that one, with no debit between, charges nothing', () => {
    const withdrawal = debit(300, '2026-12-07', '11:00');
    const creditOf50 = [
      debit(0.77, '2026-12-07', '12:00', 'OVERDRAFT_INTEREST'),
      debit(1.16, '2026-12-07', '12:00', 'OVERDRAFT_IOF'),
      credit(50, '2026-12-07', '12:00'),
    ];
    const before = [WITHDRAWAL_OF_500_ON_NOV_7, withdrawal];

    expect([
      accrue(
        -743.13,
        '2026-11-07',
        0,
        [...before, ...PARTIAL_CREDIT_ON_DEC_7],
        '2026-12-07',
      ),
      accrue(
        -695.06,
        '2026-11-07',
        0,
        [...before, ...creditOf50, ...PARTIAL_CREDIT_ON_DEC_7],
        '2026-12-07',
      ),
    ]).toStrictEqual([
      { interest: 0.77, iof: 1.16 },
      { interest: 0, iof: 0 },
    ]);
  });

  it('[JCE-04] counts the days after the last charge on the whole balance owed and measures the first rise against the base: after the Dec 7 credit left 443.13, the Dec 8 reading gives interest 1.14 and IOF 0.04, without a new 0.38%', () => {
    const movements = [WITHDRAWAL_OF_500_ON_NOV_7, ...PARTIAL_CREDIT_ON_DEC_7];

    expect(
      accrue(-443.13, '2026-11-07', 0, movements, '2026-12-08'),
    ).toStrictEqual({ interest: 1.14, iof: 0.04 });
  });

  it('[JCE-04] [T6-M6] takes a charge of interest alone as the last charge, like the ones written before OVERDRAFT_IOF existed: 43.13 charged with the Dec 7 credit of 100 leave the base of 443.13, and the Dec 8 reading gives interest 1.14 and IOF 0.04', () => {
    const movements = [
      WITHDRAWAL_OF_500_ON_NOV_7,
      debit(43.13, '2026-12-07', '10:00', 'OVERDRAFT_INTEREST'),
      credit(100, '2026-12-07', '10:00'),
    ];

    expect(
      accrue(-443.13, '2026-11-07', 0, movements, '2026-12-08'),
    ).toStrictEqual({ interest: 1.14, iof: 0.04 });
  });

  it('[JCE-04] [T6-M7] leaves out the charges from before since: after the Dec 7 credit of 600 closed the first episode, a withdrawal of 100 on Dec 10 opens another and one of 100 dated back to Dec 8 leaves 43.13 owed before it, so the Dec 12 reading measures the first rise against 0 and gives interest 0.74 and IOF 0.57 (0.38% over the whole 143.13)', () => {
    const movements = [
      WITHDRAWAL_OF_500_ON_NOV_7,
      debit(40, '2026-12-07', '10:00', 'OVERDRAFT_INTEREST'),
      debit(3.13, '2026-12-07', '10:00', 'OVERDRAFT_IOF'),
      credit(600, '2026-12-07', '10:00'),
      debit(100, '2026-12-08', '12:00'),
      debit(100, '2026-12-10', '12:00'),
    ];

    expect(
      accrue(-143.13, '2026-12-10', 0, movements, '2026-12-12'),
    ).toStrictEqual({ interest: 0.74, iof: 0.57 });
  });

  it('[JCE-04] [T6-M9] counts 0 on the day of the last charge when the balance owed ends it below the base: a second credit of 50 on Dec 7, entered after the charges that left 443.13, leaves 393.13, and the Dec 8 reading gives interest 1.01 and IOF 0.03, one day over 393.13', () => {
    const movements = [
      WITHDRAWAL_OF_500_ON_NOV_7,
      ...PARTIAL_CREDIT_ON_DEC_7,
      credit(50, '2026-12-07', '11:00'),
    ];

    expect(
      accrue(-393.13, '2026-11-07', 0, movements, '2026-12-08'),
    ).toStrictEqual({ interest: 1.01, iof: 0.03 });
  });
});
