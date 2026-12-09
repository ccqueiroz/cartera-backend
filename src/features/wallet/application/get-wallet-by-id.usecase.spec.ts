import { GetWalletByIdUseCase } from './get-wallet-by-id.usecase';
import { CreateWalletUseCase } from './create-wallet.usecase';
import { InMemoryWalletRepository } from '@/features/wallet/infra/persistence/in-memory-wallet.repository';
import { FinancialIndicatorGateway } from '@/features/wallet/domain/ports/financial-indicator.gateway.port';
import { ErrorCode } from '@/shared/kernel/errors/error-code';

const iofRates = { periodicRate: 0.000082, fixedRate: 0.003718 };
const gateway: FinancialIndicatorGateway = {
  getActiveIofRates: async () => iofRates,
};
const now = () => '2026-06-14T10:00:00.000Z';

describe('GetWalletByIdUseCase', () => {
  it('returns the owner wallet with derived fields', async () => {
    const repository = new InMemoryWalletRepository();
    let counter = 0;
    const ids = () => `id-${++counter}`;
    const { wallet } = await CreateWalletUseCase.create(
      repository,
      ids,
      now,
    ).execute({
      userId: 'u1',
      name: 'Nubank',
      hasOverdraft: true,
      overdraftLimit: 100,
    });

    const useCase = GetWalletByIdUseCase.create(repository, gateway, now);
    const result = await useCase.execute({ userId: 'u1', id: wallet.id });

    expect(result.availableBalance).toBe(100);
    expect(result.effectiveBalance).toBe(0);
    expect(result.accruedInterest).toBe(0);
  });

  it('404 (WALLET_NOT_FOUND) for the id of another user', async () => {
    const repository = new InMemoryWalletRepository();
    let counter = 0;
    const ids = () => `id-${++counter}`;
    const { wallet } = await CreateWalletUseCase.create(
      repository,
      ids,
      now,
    ).execute({ userId: 'u1', name: 'Nubank' });

    const useCase = GetWalletByIdUseCase.create(repository, gateway, now);
    await expect(
      useCase.execute({ userId: 'outro', id: wallet.id }),
    ).rejects.toMatchObject({ code: ErrorCode.WALLET_NOT_FOUND });
  });
});

describe('GetWalletByIdUseCase on the Sao Paulo civil day', () => {
  const withoutIof: FinancialIndicatorGateway = {
    getActiveIofRates: async () => ({ periodicRate: 0, fixedRate: 0 }),
  };

  it('[C6] accrues the overdraft interest up to the Sao Paulo day of now, and 0 for a wallet without an open overdraft', async () => {
    const repository = new InMemoryWalletRepository();
    let counter = 0;
    const ids = () => `id-${++counter}`;
    const create = CreateWalletUseCase.create(
      repository,
      ids,
      () => '2026-10-28T12:00:00.000Z',
    );
    // 1000 owed since 2026-10-28 at 30% a month and no IOF compound at 1% a day:
    // 3 interest days up to 2026-10-31 give 30.30, and 4 days up to 2026-11-01 would give 40.60.
    const { wallet: inOverdraft } = await create.execute({
      userId: 'u1',
      name: 'Itau',
      balance: -1000,
      hasOverdraft: true,
      overdraftLimit: 1000,
      overdraftMonthlyRate: 0.3,
    });
    const { wallet: notInOverdraft } = await create.execute({
      userId: 'u1',
      name: 'Inter',
      balance: 100,
      hasOverdraft: true,
      overdraftLimit: 500,
    });
    const getById = GetWalletByIdUseCase.create(
      repository,
      withoutIof,
      () => '2026-11-01T01:00:00.000Z',
    );

    expect([
      (await getById.execute({ userId: 'u1', id: inOverdraft.id }))
        .accruedInterest,
      (await getById.execute({ userId: 'u1', id: notInOverdraft.id }))
        .accruedInterest,
    ]).toStrictEqual([30.3, 0]);
  });
});
