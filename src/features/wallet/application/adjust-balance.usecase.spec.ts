import {
  AdjustBalanceUseCase,
  WalletAdjustOperation,
} from './adjust-balance.usecase';
import { CreateWalletUseCase } from './create-wallet.usecase';
import { InMemoryWalletRepository } from '@/features/wallet/infra/persistence/in-memory-wallet.repository';
import { FinancialIndicatorGateway } from '@/features/wallet/domain/ports/financial-indicator.gateway.port';
import { WalletWarning } from '@/features/wallet/domain/wallet-warnings';
import { ValidationError } from '@/shared/kernel/errors/domain.error';
import { ErrorCode } from '@/shared/kernel/errors/error-code';
import { DeleteWalletUseCase } from './delete-wallet.usecase';

function makeIds() {
  let counter = 0;
  return () => `id-${++counter}`;
}

const iofRates = { periodicRate: 0.000082, fixedRate: 0.0038 };
const gateway: FinancialIndicatorGateway = {
  getActiveIofRates: async () => iofRates,
};

async function seedWallet(
  repository: InMemoryWalletRepository,
  ids: () => string,
  overrides: { overdraftLimit?: number; overdraftMonthlyRate?: number } = {},
) {
  const create = CreateWalletUseCase.create(
    repository,
    ids,
    () => '2026-06-01T00:00:00.000Z',
  );
  const hasOverdraft =
    overrides.overdraftLimit !== undefined ||
    overrides.overdraftMonthlyRate !== undefined;
  const { wallet } = await create.execute({
    userId: 'u1',
    name: 'Nubank',
    hasOverdraft,
    overdraftLimit: hasOverdraft
      ? overrides.overdraftLimit ?? 100000
      : undefined,
    overdraftMonthlyRate: overrides.overdraftMonthlyRate,
  });
  return wallet.id;
}

describe('AdjustBalanceUseCase', () => {
  it('withdrawal below the balance executes and returns BALANCE_NEGATIVE (never blocks)', async () => {
    const repository = new InMemoryWalletRepository();
    const ids = makeIds();
    const id = await seedWallet(repository, ids);
    const useCase = AdjustBalanceUseCase.create(
      repository,
      gateway,
      ids,
      () => '2026-06-01T12:00:00.000Z',
    );

    const result = await useCase.execute({
      userId: 'u1',
      id,
      operation: WalletAdjustOperation.WITHDRAW,
      amount: 1000,
      occurredAt: '2026-06-01',
    });

    expect(result.wallet.balance).toBe(-1000);
    expect(result.warnings).toContain(WalletWarning.BALANCE_NEGATIVE);
    expect(result.warnings).not.toContain(
      WalletWarning.OVERDRAFT_LIMIT_EXCEEDED,
    );
    expect(result.movements[0].direction).toBe('DEBIT');
    expect(result.movements[0].refType).toBe('ADJUST');
  });

  it('withdrawal beyond the limit returns OVERDRAFT_LIMIT_EXCEEDED', async () => {
    const repository = new InMemoryWalletRepository();
    const ids = makeIds();
    const id = await seedWallet(repository, ids, { overdraftLimit: 100 });
    const useCase = AdjustBalanceUseCase.create(
      repository,
      gateway,
      ids,
      () => '2026-06-01T12:00:00.000Z',
    );

    const result = await useCase.execute({
      userId: 'u1',
      id,
      operation: WalletAdjustOperation.WITHDRAW,
      amount: 150,
      occurredAt: '2026-06-01',
    });

    expect(result.warnings).toContain(WalletWarning.OVERDRAFT_LIMIT_EXCEEDED);
  });

  it('amount <= 0 is rejected', async () => {
    const repository = new InMemoryWalletRepository();
    const ids = makeIds();
    const id = await seedWallet(repository, ids);
    const useCase = AdjustBalanceUseCase.create(
      repository,
      gateway,
      ids,
      () => '2026-06-01T12:00:00.000Z',
    );

    await expect(
      useCase.execute({
        userId: 'u1',
        id,
        operation: WalletAdjustOperation.WITHDRAW,
        amount: 0,
        occurredAt: '2026-06-01',
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('[JCE-06] deposit records OVERDRAFT_INTEREST 48.81 and then OVERDRAFT_IOF 5.03 before the credit of 1200, on the date and time of the credit, and closes the episode at 146.16', async () => {
    const repository = new InMemoryWalletRepository();
    const ids = makeIds();
    const id = await seedWallet(repository, ids, { overdraftMonthlyRate: 0.1 });

    const withdraw = AdjustBalanceUseCase.create(
      repository,
      gateway,
      ids,
      () => '2026-06-01T12:00:00.000Z',
    );
    await withdraw.execute({
      userId: 'u1',
      id,
      operation: WalletAdjustOperation.WITHDRAW,
      amount: 1000,
      occurredAt: '2026-06-01',
    });

    const deposit = AdjustBalanceUseCase.create(
      repository,
      gateway,
      ids,
      () => '2026-06-16T12:00:00.000Z',
    );
    const result = await deposit.execute({
      userId: 'u1',
      id,
      operation: WalletAdjustOperation.DEPOSIT,
      amount: 1200,
      occurredAt: '2026-06-16',
    });

    const atCredit = {
      id: expect.any(String),
      walletId: id,
      refId: null,
      occurredAt: '2026-06-16',
      createdAt: '2026-06-16T12:00:00.000Z',
    };
    expect(result.movements).toStrictEqual([
      {
        ...atCredit,
        direction: 'DEBIT',
        amount: 48.81,
        refType: 'OVERDRAFT_INTEREST',
      },
      {
        ...atCredit,
        direction: 'DEBIT',
        amount: 5.03,
        refType: 'OVERDRAFT_IOF',
      },
      { ...atCredit, direction: 'CREDIT', amount: 1200, refType: 'ADJUST' },
    ]);
    expect(result.wallet.balance).toBe(146.16);
    expect(result.wallet.overdraft?.since).toBeNull();
  });

  it('[JCE-06] [T7-M4] deposit at a monthly rate of 0 records only OVERDRAFT_IOF 3.13 before the credit of 600, with no zero interest charge, and closes the episode at 96.87', async () => {
    const repository = new InMemoryWalletRepository();
    const ids = makeIds();
    const id = await seedWallet(repository, ids, {
      overdraftLimit: 1000,
      overdraftMonthlyRate: 0,
    });
    await AdjustBalanceUseCase.create(
      repository,
      gateway,
      ids,
      () => '2026-11-07T12:00:00.000Z',
    ).execute({
      userId: 'u1',
      id,
      operation: WalletAdjustOperation.WITHDRAW,
      amount: 500,
      occurredAt: '2026-11-07',
    });

    const result = await AdjustBalanceUseCase.create(
      repository,
      gateway,
      ids,
      () => '2026-12-07T12:00:00.000Z',
    ).execute({
      userId: 'u1',
      id,
      operation: WalletAdjustOperation.DEPOSIT,
      amount: 600,
      occurredAt: '2026-12-07',
    });

    expect(
      result.movements.map(({ direction, amount, refType }) => ({
        direction,
        amount,
        refType,
      })),
    ).toStrictEqual([
      { direction: 'DEBIT', amount: 3.13, refType: 'OVERDRAFT_IOF' },
      { direction: 'CREDIT', amount: 600, refType: 'ADJUST' },
    ]);
    expect(result.wallet.balance).toBe(96.87);
    expect(result.wallet.overdraft?.since).toBeNull();
  });

  it.each([
    ['removed', 100, ErrorCode.WALLET_DELETED],
    ['missing', 100, ErrorCode.WALLET_NOT_FOUND],
    ['missing', 0, ErrorCode.INVALID_WALLET_ADJUST_AMOUNT],
  ])(
    '[CDC-05] adjusting a %s wallet by %d rejects with %s',
    async (wallet, amount, code) => {
      const repository = new InMemoryWalletRepository();
      const ids = makeIds();
      const now = () => '2026-06-01T12:00:00.000Z';
      const id = await seedWallet(repository, ids);
      await DeleteWalletUseCase.create(repository, now).execute({
        userId: 'u1',
        id,
      });

      await expect(
        AdjustBalanceUseCase.create(repository, gateway, ids, now).execute({
          userId: 'u1',
          id: wallet === 'removed' ? id : wallet,
          operation: WalletAdjustOperation.DEPOSIT,
          amount,
        }),
      ).rejects.toMatchObject({ code });
    },
  );
});

describe('AdjustBalanceUseCase on the Sao Paulo civil day', () => {
  it('[C5] dates a deposit and a withdrawal without occurredAt on the Sao Paulo day of now, and keeps an informed occurredAt as it came', async () => {
    const repository = new InMemoryWalletRepository();
    const ids = makeIds();
    const id = await seedWallet(repository, ids);
    const adjust = AdjustBalanceUseCase.create(
      repository,
      gateway,
      ids,
      () => '2026-11-01T01:00:00.000Z',
    );
    const datesOf = async (
      operation: WalletAdjustOperation,
      occurredAt?: string,
    ) =>
      (
        await adjust.execute({
          userId: 'u1',
          id,
          operation,
          amount: 10,
          occurredAt,
        })
      ).movements.map((movement) => movement.occurredAt);

    expect([
      await datesOf(WalletAdjustOperation.DEPOSIT),
      await datesOf(WalletAdjustOperation.WITHDRAW),
      await datesOf(WalletAdjustOperation.WITHDRAW, '2026-10-15'),
    ]).toStrictEqual([['2026-10-31'], ['2026-10-31'], ['2026-10-15']]);
  });
});

describe('AdjustBalanceUseCase with a grace period', () => {
  it('[JCE-04] a partial deposit of 100 on -1000 since 2026-06-01 with 5 grace days leaves -931.02 and keeps the episode since 2026-06-01, with no restart', async () => {
    const repository = new InMemoryWalletRepository();
    const ids = makeIds();
    const { wallet } = await CreateWalletUseCase.create(
      repository,
      ids,
      () => '2026-06-01T00:00:00.000Z',
    ).execute({
      userId: 'u1',
      name: 'Nubank',
      hasOverdraft: true,
      overdraftLimit: 100000,
      overdraftMonthlyRate: 0.08,
      overdraftGraceDays: 5,
    });
    const adjust = (
      operation: WalletAdjustOperation,
      amount: number,
      occurredAt: string,
    ) =>
      AdjustBalanceUseCase.create(
        repository,
        gateway,
        ids,
        () => `${occurredAt}T12:00:00.000Z`,
      ).execute({ userId: 'u1', id: wallet.id, operation, amount, occurredAt });

    await adjust(WalletAdjustOperation.WITHDRAW, 1000, '2026-06-01');
    const result = await adjust(
      WalletAdjustOperation.DEPOSIT,
      100,
      '2026-06-16',
    );

    expect(result.wallet.balance).toBe(-931.02);
    expect(result.wallet.overdraft?.since).toBe('2026-06-01');
  });
});
