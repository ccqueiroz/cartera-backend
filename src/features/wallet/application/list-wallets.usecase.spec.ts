import { ListWalletsUseCase } from './list-wallets.usecase';
import { CreateWalletUseCase } from './create-wallet.usecase';
import { DeleteWalletUseCase } from './delete-wallet.usecase';
import { InMemoryWalletRepository } from '@/features/wallet/infra/persistence/in-memory-wallet.repository';
import { FinancialIndicatorGateway } from '@/features/wallet/domain/ports/financial-indicator.gateway.port';
import { Wallet } from '@/features/wallet/domain/wallet.entity';
import { PaginationParams, SortOrder } from '@/shared/query/page';

const iofRates = { periodicRate: 0.000082, fixedRate: 0.0038 };
const gateway: FinancialIndicatorGateway = {
  getActiveIofRates: async () => iofRates,
};
const now = () => '2026-06-14T10:00:00.000Z';

describe('ListWalletsUseCase', () => {
  it('returns only the owner active wallets, paginated', async () => {
    const repository = new InMemoryWalletRepository();
    let counter = 0;
    const ids = () => `id-${++counter}`;
    const create = CreateWalletUseCase.create(repository, ids, now);
    await create.execute({ userId: 'u1', name: 'A' });
    const { wallet: b } = await create.execute({ userId: 'u1', name: 'B' });
    await create.execute({ userId: 'outro', name: 'C' });
    await DeleteWalletUseCase.create(repository, now).execute({
      userId: 'u1',
      id: b.id,
    });

    const useCase = ListWalletsUseCase.create(repository, gateway, now);
    const page = await useCase.execute({ userId: 'u1' });

    expect(page.totalElements).toBe(1);
    expect(page.content[0].name).toBe('A');
  });
});

const WALLETS = [
  ['w1', 'Nubank', 300, false, '2026-06-12T09:00:00.000Z'],
  ['w2', 'Caixa', 100, true, '2026-06-10T09:00:00.000Z'],
  ['w3', 'Inter', 200, false, '2026-06-14T09:00:00.000Z'],
] as const;

async function listWith(params: PaginationParams) {
  const repository = new InMemoryWalletRepository();
  for (const [id, name, balance, isDefault, createdAt] of WALLETS)
    await repository.create(
      Wallet.create({ id, userId: 'u1', name, balance, isDefault, createdAt }),
      [],
    );

  const page = await ListWalletsUseCase.create(
    repository,
    gateway,
    now,
  ).execute({ userId: 'u1', params });
  return { ...page, content: page.content.map(({ name }) => name) };
}

describe('[BK2-48] ListWalletsUseCase params', () => {
  it.each([
    ['name', SortOrder.ASC, ['Caixa', 'Inter', 'Nubank']],
    ['balance', SortOrder.DESC, ['Nubank', 'Inter', 'Caixa']],
    ['createdAt', SortOrder.DESC, ['Inter', 'Nubank', 'Caixa']],
  ])(
    'orders by %s %s and returns that ordering',
    async (field, direction, names) => {
      const page = await listWith({ ordering: { [field]: direction } });

      expect(page.content).toEqual(names);
      expect(page.ordering).toEqual({ [field]: direction });
    },
  );

  it.each([
    [{ sort: { field: 'isDefault', value: 'true' } }, ['Caixa']],
    [
      { searchByDate: { field: 'createdAt', exactlyDate: '2026-06-12' } },
      ['Nubank'],
    ],
  ])('keeps only the wallets matching %j', async (params, names) => {
    expect((await listWith(params)).content).toEqual(names);
  });

  it('pages by the params page and size with totalPages and a null ordering', async () => {
    expect(await listWith({ page: 1, size: 2 })).toEqual({
      content: ['Inter'],
      page: 1,
      size: 2,
      totalElements: 3,
      totalPages: 2,
      ordering: null,
    });
  });
});

describe('ListWalletsUseCase on the Sao Paulo civil day', () => {
  const withoutIof: FinancialIndicatorGateway = {
    getActiveIofRates: async () => ({ periodicRate: 0, fixedRate: 0 }),
  };

  it('[C6] accrues the overdraft interest of each wallet up to the Sao Paulo day of now, and 0 for a wallet without an open overdraft', async () => {
    const repository = new InMemoryWalletRepository();
    let counter = 0;
    const ids = () => `id-${++counter}`;
    const create = CreateWalletUseCase.create(
      repository,
      ids,
      () => '2026-10-28T12:00:00.000Z',
    );
    // 1000 owed since 2026-10-28 at 30% a month and no IOF compound at 1.3^(1/30) a day:
    // 3 interest days up to 2026-10-31 give 26.58, and 4 days up to 2026-11-01 would give 35.60.
    await create.execute({
      userId: 'u1',
      name: 'Itau',
      balance: -1000,
      hasOverdraft: true,
      overdraftLimit: 1000,
      overdraftMonthlyRate: 0.3,
    });
    await create.execute({
      userId: 'u1',
      name: 'Inter',
      balance: 100,
      hasOverdraft: true,
      overdraftLimit: 500,
    });

    const page = await ListWalletsUseCase.create(
      repository,
      withoutIof,
      () => '2026-11-01T01:00:00.000Z',
    ).execute({ userId: 'u1' });

    expect(
      page.content.map(({ name, accruedInterest }) => [name, accruedInterest]),
    ).toStrictEqual([
      ['Itau', 26.58],
      ['Inter', 0],
    ]);
  });

  it('[JCE-05] sums the overdraft interest and the IOF in accruedInterest and amountToPay of each wallet: 500 owed since Nov 7 at 8% a month, read on the Sao Paulo Dec 7, give 40.00 + 3.13 = 43.13 and 543.13', async () => {
    const repository = new InMemoryWalletRepository();
    let counter = 0;
    const ids = () => `id-${++counter}`;
    await CreateWalletUseCase.create(
      repository,
      ids,
      () => '2026-11-07T12:00:00.000Z',
    ).execute({
      userId: 'u1',
      name: 'Itau',
      balance: -500,
      hasOverdraft: true,
      overdraftLimit: 1000,
      overdraftMonthlyRate: 0.08,
    });

    const page = await ListWalletsUseCase.create(
      repository,
      gateway,
      () => '2026-12-08T01:00:00.000Z',
    ).execute({ userId: 'u1' });

    expect(
      page.content.map(({ accruedInterest, amountToPay }) => [
        accruedInterest,
        amountToPay,
      ]),
    ).toStrictEqual([[43.13, 543.13]]);
  });
});
