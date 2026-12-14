import { CreditWalletUseCase } from './credit-wallet.usecase';
import { GetWalletByIdUseCase } from './get-wallet-by-id.usecase';
import { InMemoryWalletRepository } from '@/features/wallet/infra/persistence/in-memory-wallet.repository';
import { FinancialIndicatorGateway } from '@/features/wallet/domain/ports/financial-indicator.gateway.port';
import { Wallet } from '@/features/wallet/domain/wallet.entity';
import { WalletMovement } from '@/features/wallet/domain/wallet-movement.entity';
import {
  WalletMovementDirectionEnum,
  WalletMovementRefTypeEnum,
} from '@/features/wallet/domain/enums/wallet-movement.enums';
import { Money } from '@/shared/kernel/value-objects/money.vo';
import { ValidationError } from '@/shared/kernel/errors/domain.error';
import { ErrorCode } from '@/shared/kernel/errors/error-code';
import { errorCatalog } from '@/shared/kernel/errors/error-catalog';

const gateway: FinancialIndicatorGateway = {
  getActiveIofRates: async () => ({
    periodicRate: 0.000082,
    fixedRate: 0.0038,
  }),
};

const walletAt = (
  balance: number,
  since: string,
  monthlyRate = 0.08,
  graceDays = 0,
) =>
  Wallet.create({
    id: 'w1',
    userId: 'u1',
    name: 'Nubank',
    balance,
    createdAt: `${since}T12:00:00.000Z`,
    hasOverdraft: true,
    overdraftLimit: 1000,
    overdraftMonthlyRate: monthlyRate,
    overdraftGraceDays: graceDays,
  });

function credit(
  repository: InMemoryWalletRepository,
  wallet: Wallet,
  amount: number,
  at: string,
  rates: FinancialIndicatorGateway = gateway,
) {
  let next = 0;
  return CreditWalletUseCase.create(
    repository,
    rates,
    () => `charge-${++next}`,
  ).execute(wallet, Money.create(amount), at.slice(0, 10), at);
}

/** O chamador grava os encargos antes do crédito dele, com a mesma data e o mesmo horário. */
async function record(
  repository: InMemoryWalletRepository,
  wallet: Wallet,
  charges: WalletMovement[],
  amount: number,
  at: string,
) {
  await repository.create(wallet, [
    ...charges,
    WalletMovement.create({
      id: `credit-${at}`,
      userId: 'u1',
      walletId: 'w1',
      direction: WalletMovementDirectionEnum.CREDIT,
      amount: Money.create(amount),
      refType: WalletMovementRefTypeEnum.ADJUST,
      refId: null,
      occurredAt: at.slice(0, 10),
      createdAt: at,
    }),
  ]);
}

const brief = (movement: WalletMovement) => [
  movement.refType,
  movement.amount.value,
];

describe('CreditWalletUseCase', () => {
  it('[JCE-06] a credit of 600 on -500 since 2026-11-07 returns OVERDRAFT_INTEREST 40.00 and then OVERDRAFT_IOF 3.13 of the owner, on the date and time received, saves nothing and closes the episode at 56.87', async () => {
    const repository = new InMemoryWalletRepository();
    const wallet = walletAt(-500, '2026-11-07');

    const charges = await credit(
      repository,
      wallet,
      600,
      '2026-12-07T15:00:00.000Z',
    );

    const charge = {
      userId: 'u1',
      walletId: 'w1',
      direction: 'DEBIT',
      refId: null,
      occurredAt: '2026-12-07',
      createdAt: '2026-12-07T15:00:00.000Z',
    };
    expect(charges.map((movement) => movement.toPersistence())).toStrictEqual([
      { ...charge, id: 'charge-1', amount: 40, refType: 'OVERDRAFT_INTEREST' },
      { ...charge, id: 'charge-2', amount: 3.13, refType: 'OVERDRAFT_IOF' },
    ]);
    expect(wallet.balance.value).toBe(56.87);
    expect(wallet.overdraftSince).toBeNull();
    expect(await repository.listMovements('w1', 'u1')).toStrictEqual([]);
  });

  it('[JCE-06] a credit of 500 charges 40.00 and 3.13 and keeps the episode open since 2026-11-07 at -43.13, and a second credit that day with no debit between reads the recorded charges and charges nothing', async () => {
    const repository = new InMemoryWalletRepository();
    const wallet = walletAt(-500, '2026-11-07');

    const charges = await credit(
      repository,
      wallet,
      500,
      '2026-12-07T15:00:00.000Z',
    );
    expect(charges.map(brief)).toStrictEqual([
      ['OVERDRAFT_INTEREST', 40],
      ['OVERDRAFT_IOF', 3.13],
    ]);
    expect(wallet.balance.value).toBe(-43.13);
    expect(wallet.overdraftSince).toBe('2026-11-07');

    await record(repository, wallet, charges, 500, '2026-12-07T15:00:00.000Z');
    expect(
      await credit(repository, wallet, 100, '2026-12-07T16:00:00.000Z'),
    ).toStrictEqual([]);
    expect(wallet.balance.value).toBe(56.87);
  });

  it('[JCE-04] a partial credit of 100 on -1000 since 2026-06-01 with 5 grace days charges 25.99 and 5.03, keeps the episode since 2026-06-01 at -931.02 and the reading of 2026-06-17 owes 2.47', async () => {
    const repository = new InMemoryWalletRepository();
    const wallet = walletAt(-1000, '2026-06-01', 0.08, 5);

    const charges = await credit(
      repository,
      wallet,
      100,
      '2026-06-16T15:00:00.000Z',
    );
    await record(repository, wallet, charges, 100, '2026-06-16T15:00:00.000Z');
    const read = await GetWalletByIdUseCase.create(
      repository,
      gateway,
      () => '2026-06-17T15:00:00.000Z',
    ).execute({ userId: 'u1', id: 'w1' });

    expect(charges.map(brief)).toStrictEqual([
      ['OVERDRAFT_INTEREST', 25.99],
      ['OVERDRAFT_IOF', 5.03],
    ]);
    expect(read.balance).toBe(-931.02);
    expect(read.overdraft?.since).toBe('2026-06-01');
    expect(read.accruedInterest).toBe(2.47);
  });

  it('[JCE-06] a credit to a wallet with no open episode reads neither the statement nor the IOF rates and only adds the amount', async () => {
    const repository = new InMemoryWalletRepository();
    repository.listMovements = () => Promise.reject(new Error('statement'));
    const rates = {
      getActiveIofRates: () => Promise.reject(new Error('rates')),
    };
    const wallet = walletAt(50, '2026-11-07');

    expect(
      await credit(repository, wallet, 100, '2026-12-07T15:00:00.000Z', rates),
    ).toStrictEqual([]);
    expect(wallet.balance.value).toBe(150);
    expect(wallet.overdraftSince).toBeNull();
  });

  it('[JCE-06] at a monthly rate of 0 a credit of 600 returns only OVERDRAFT_IOF 3.13 and closes the episode at 96.87', async () => {
    const wallet = walletAt(-500, '2026-11-07', 0);

    const charges = await credit(
      new InMemoryWalletRepository(),
      wallet,
      600,
      '2026-12-07T15:00:00.000Z',
    );

    expect(charges.map(brief)).toStrictEqual([['OVERDRAFT_IOF', 3.13]]);
    expect(wallet.balance.value).toBe(96.87);
    expect(wallet.overdraftSince).toBeNull();
  });

  it('[JCE-06] a credit of 600 dated the day before the episode opened charges nothing and closes the episode at 100', async () => {
    const wallet = walletAt(-500, '2026-11-07');

    expect(
      await credit(
        new InMemoryWalletRepository(),
        wallet,
        600,
        '2026-11-06T15:00:00.000Z',
      ),
    ).toStrictEqual([]);
    expect(wallet.balance.value).toBe(100);
    expect(wallet.overdraftSince).toBeNull();
  });

  it.each(['statement', 'IOF rates'])(
    '[JCE-06] a failed read of the %s rejects with the same error and leaves the wallet as it was',
    async (source) => {
      const failure = new Error(source);
      const repository = new InMemoryWalletRepository();
      if (source === 'statement')
        repository.listMovements = () => Promise.reject(failure);
      const rates =
        source === 'statement'
          ? gateway
          : { getActiveIofRates: () => Promise.reject(failure) };
      const wallet = walletAt(-500, '2026-11-07');

      await expect(
        credit(repository, wallet, 600, '2026-12-07T15:00:00.000Z', rates),
      ).rejects.toBe(failure);
      expect(wallet.balance.value).toBe(-500);
    },
  );
});

/** O crédito com a data separada do horário, para lançar num dia que não é o do relógio. */
function creditOn(
  repository: InMemoryWalletRepository,
  wallet: Wallet,
  amount: number,
  occurredAt: string,
  at: string,
) {
  return CreditWalletUseCase.create(
    repository,
    gateway,
    () => 'charge',
  ).execute(wallet, Money.create(amount), occurredAt, at);
}

describe('CreditWalletUseCase on the Sao Paulo civil day', () => {
  it('[JCE-11] at 15:00 UTC of 2026-12-14 a credit dated 2026-12-15 rejects with the ValidationError MOVEMENT_DATE_IN_FUTURE before reading the statement and leaves the wallet at -500 since 2026-11-07, and one dated 2026-12-14 reads it and closes the episode', async () => {
    const repository = new InMemoryWalletRepository();
    const reads: string[] = [];
    const listMovements = repository.listMovements.bind(repository);
    repository.listMovements = (walletId, userId) => {
      reads.push(walletId);
      return listMovements(walletId, userId);
    };
    const wallet = walletAt(-500, '2026-11-07');
    const before = wallet.toPersistence();

    const error = await creditOn(
      repository,
      wallet,
      600,
      '2026-12-15',
      '2026-12-14T15:00:00.000Z',
    ).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ValidationError);
    expect(error).toMatchObject({ code: ErrorCode.MOVEMENT_DATE_IN_FUTURE });
    expect(errorCatalog[ErrorCode.MOVEMENT_DATE_IN_FUTURE]()).toBe(
      'A data do lançamento não pode ser futura.',
    );
    expect(reads).toStrictEqual([]);
    expect(wallet.toPersistence()).toStrictEqual(before);

    await creditOn(
      repository,
      wallet,
      600,
      '2026-12-14',
      '2026-12-14T15:00:00.000Z',
    );
    expect(reads).toStrictEqual(['w1']);
    expect(wallet.overdraftSince).toBeNull();
  });

  it('[JCE-11] at 02:00 UTC of 2026-12-15, still 2026-12-14 in Sao Paulo, a credit dated 2026-12-15 rejects with MOVEMENT_DATE_IN_FUTURE and leaves -500, and one dated 2026-12-14 closes the episode', async () => {
    const repository = new InMemoryWalletRepository();
    const wallet = walletAt(-500, '2026-11-07');

    await expect(
      creditOn(
        repository,
        wallet,
        600,
        '2026-12-15',
        '2026-12-15T02:00:00.000Z',
      ),
    ).rejects.toMatchObject({ code: ErrorCode.MOVEMENT_DATE_IN_FUTURE });
    expect(wallet.balance.value).toBe(-500);

    await creditOn(
      repository,
      wallet,
      600,
      '2026-12-14',
      '2026-12-15T02:00:00.000Z',
    );
    expect(wallet.overdraftSince).toBeNull();
  });

  it('[JCE-11] at 15:00 UTC of 2026-12-14 a credit dated 2026-12-15 to a wallet with no open episode rejects with MOVEMENT_DATE_IN_FUTURE and leaves the wallet at 50', async () => {
    const wallet = walletAt(50, '2026-11-07');
    const before = wallet.toPersistence();

    await expect(
      creditOn(
        new InMemoryWalletRepository(),
        wallet,
        100,
        '2026-12-15',
        '2026-12-14T15:00:00.000Z',
      ),
    ).rejects.toMatchObject({ code: ErrorCode.MOVEMENT_DATE_IN_FUTURE });
    expect(wallet.toPersistence()).toStrictEqual(before);
  });

  it('[JCE-11] [T9-M2] at 02:00 UTC of 2026-12-15, still 2026-12-14 in Sao Paulo, a credit dated 2026-12-15 to a wallet with no open episode rejects with MOVEMENT_DATE_IN_FUTURE and leaves the wallet at 50', async () => {
    const wallet = walletAt(50, '2026-11-07');
    const before = wallet.toPersistence();

    await expect(
      creditOn(
        new InMemoryWalletRepository(),
        wallet,
        100,
        '2026-12-15',
        '2026-12-15T02:00:00.000Z',
      ),
    ).rejects.toMatchObject({ code: ErrorCode.MOVEMENT_DATE_IN_FUTURE });
    expect(wallet.toPersistence()).toStrictEqual(before);
  });
});
