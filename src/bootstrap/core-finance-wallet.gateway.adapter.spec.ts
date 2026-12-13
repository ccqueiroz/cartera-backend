import { CoreFinanceWalletGatewayAdapter } from '@/bootstrap/core-finance-wallet.gateway.adapter';
import {
  WalletMovementSpec,
  WalletTxContext,
} from '@/features/core-finance/shared/ports/wallet.gateway.port';
import { Wallet } from '@/features/wallet/domain/wallet.entity';
import { WalletMovement } from '@/features/wallet/domain/wallet-movement.entity';
import { CreditWalletUseCase } from '@/features/wallet/application/credit-wallet.usecase';
import { InMemoryWalletRepository } from '@/features/wallet/infra/persistence/in-memory-wallet.repository';
import { Money } from '@/shared/kernel/value-objects/money.vo';

const ctx = { txn: {} } as WalletTxContext;

function setup() {
  const wallets = {
    findActiveByIdTx: jest.fn(),
    findLatestSettlementTx: jest.fn(),
    saveWithMovementsTx: jest.fn().mockResolvedValue(undefined),
  };
  const creditWallet = { execute: jest.fn().mockResolvedValue([]) };
  const adapter = CoreFinanceWalletGatewayAdapter.create(wallets, creditWallet);
  return { wallets, creditWallet, adapter };
}

/** A credit received on 2026-12-07 at 15:00, as a coordinator builds it. */
const received = (id: string, amount: number): WalletMovementSpec => ({
  id,
  userId: 'user-1',
  walletId: 'w1',
  direction: 'CREDIT',
  amount,
  refType: 'SETTLEMENT',
  refId: `leaf-${id}`,
  occurredAt: '2026-12-07',
  createdAt: '2026-12-07T15:00:00.000Z',
});

function wallet(): Wallet {
  return Wallet.create({
    id: 'w1',
    userId: 'user-1',
    name: 'Main',
    balance: 100,
    createdAt: '2026-06-01T00:00:00.000Z',
  });
}

describe('CoreFinanceWalletGatewayAdapter', () => {
  it('[CDC-06] loadWalletTx returns the wallet that findActiveByIdTx reads in the same ctx', async () => {
    const { wallets, adapter } = setup();
    const loaded = wallet();
    wallets.findActiveByIdTx.mockResolvedValue(loaded);

    await expect(adapter.loadWalletTx(ctx, 'w1', 'user-1')).resolves.toBe(
      loaded,
    );
    expect(wallets.findActiveByIdTx).toHaveBeenCalledWith(ctx, 'w1', 'user-1');
  });

  it('[CDC-06] findLatestSettlementTx returns the walletId and the amount of the latest settlement, and null without one', async () => {
    const { wallets, adapter } = setup();
    wallets.findLatestSettlementTx
      .mockResolvedValueOnce(
        WalletMovement.create({
          id: 'mov-9',
          userId: 'user-1',
          walletId: 'w7',
          direction: 'DEBIT',
          amount: Money.create(30),
          refType: 'SETTLEMENT',
          refId: 'leaf-1',
          occurredAt: '2026-06-05',
          createdAt: '2026-06-05T10:00:00.000Z',
        }),
      )
      .mockResolvedValueOnce(null);

    await expect(
      adapter.findLatestSettlementTx(ctx, 'leaf-1', 'user-1'),
    ).resolves.toEqual({ walletId: 'w7', amount: 30 });
    expect(wallets.findLatestSettlementTx).toHaveBeenCalledWith(
      ctx,
      'leaf-1',
      'user-1',
    );
    await expect(
      adapter.findLatestSettlementTx(ctx, 'leaf-2', 'user-1'),
    ).resolves.toBeNull();
  });

  it('[CDC-06] saveWalletTx saves the wallet and each spec as a WalletMovement through saveWithMovementsTx in the same ctx', async () => {
    const { wallets, adapter } = setup();
    const saved = wallet();
    const debit: WalletMovementSpec = {
      id: 'mov-1',
      userId: 'user-1',
      walletId: 'w1',
      direction: 'DEBIT',
      amount: 30,
      refType: 'SETTLEMENT',
      refId: 'leaf-1',
      occurredAt: '2026-06-05',
      createdAt: '2026-06-05T10:00:00.000Z',
    };
    const specs: WalletMovementSpec[] = [
      debit,
      {
        ...debit,
        id: 'mov-2',
        direction: 'CREDIT',
        amount: 12.5,
        refType: 'SETTLEMENT_REVERSAL',
        createdAt: '2026-06-06T10:00:00.000Z',
      },
    ];

    await adapter.saveWalletTx(ctx, saved, specs);

    expect(wallets.saveWithMovementsTx).toHaveBeenCalledTimes(1);
    const [passedCtx, passedWallet, movements] =
      wallets.saveWithMovementsTx.mock.calls[0];
    expect(passedCtx).toBe(ctx);
    expect(passedWallet).toBe(saved);
    expect(
      movements.map((movement: unknown) => movement instanceof WalletMovement),
    ).toEqual([true, true]);
    expect(
      movements.map((movement: WalletMovement) => movement.toPersistence()),
    ).toEqual(specs);
  });

  it('[CDC-06] loadWalletTx and findLatestSettlementTx pass the very ctx they receive to the wallet internal', async () => {
    const { wallets, adapter } = setup();
    wallets.findActiveByIdTx.mockResolvedValue(null);
    wallets.findLatestSettlementTx.mockResolvedValue(null);

    await adapter.loadWalletTx(ctx, 'w1', 'user-1');
    await adapter.findLatestSettlementTx(ctx, 'leaf-1', 'user-1');

    expect(wallets.findActiveByIdTx.mock.calls[0][0]).toBe(ctx);
    expect(wallets.findLatestSettlementTx.mock.calls[0][0]).toBe(ctx);
  });

  it('[CDC-06] saveWalletTx saves a zero-amount movement with the same 9 fields, as the settlement saved it before', async () => {
    const { wallets, adapter } = setup();
    const zero: WalletMovementSpec = {
      id: 'mov-0',
      userId: 'user-1',
      walletId: 'w1',
      direction: 'DEBIT',
      amount: 0,
      refType: 'SETTLEMENT',
      refId: 'leaf-1',
      occurredAt: '2026-06-05',
      createdAt: '2026-06-05T10:00:00.000Z',
    };

    await expect(
      adapter.saveWalletTx(ctx, wallet(), [zero]),
    ).resolves.toBeUndefined();
    const [passedCtx, , movements] = wallets.saveWithMovementsTx.mock.calls[0];
    expect(passedCtx).toBe(ctx);
    expect(movements[0]).toBeInstanceOf(WalletMovement);
    expect(
      movements.map((movement: WalletMovement) => movement.toPersistence()),
    ).toEqual([zero]);
  });

  it('[JCE-08] creditWalletTx credits the sum through the wallet credit on the date and at the time of the first movement, and saves its charges and then the movements in one saveWithMovementsTx call in the same ctx', async () => {
    const { wallets, creditWallet, adapter } = setup();
    const credited = wallet();
    const charges = [{ id: 'interest' }, { id: 'iof' }];
    creditWallet.execute.mockResolvedValue(charges);
    const movements = [
      received('mov-1', 200),
      {
        ...received('mov-2', 300),
        occurredAt: '2026-12-08',
        createdAt: '2026-12-08T09:00:00.000Z',
      },
    ];

    await adapter.creditWalletTx(ctx, credited, movements);

    expect(creditWallet.execute).toHaveBeenCalledTimes(1);
    const [creditedWallet, amount, occurredAt, updatedAt] =
      creditWallet.execute.mock.calls[0];
    expect(creditedWallet).toBe(credited);
    expect([amount.value, occurredAt, updatedAt]).toStrictEqual([
      500,
      '2026-12-07',
      '2026-12-07T15:00:00.000Z',
    ]);
    expect(wallets.saveWithMovementsTx).toHaveBeenCalledTimes(1);
    const [passedCtx, passedWallet, saved] =
      wallets.saveWithMovementsTx.mock.calls[0];
    expect(passedCtx).toBe(ctx);
    expect(passedWallet).toBe(credited);
    expect(saved.slice(0, 2)).toStrictEqual(charges);
    expect(
      saved
        .slice(2)
        .map((movement: WalletMovement) => movement.toPersistence()),
    ).toStrictEqual(movements);
  });

  it('[JCE-08] creditWalletTx with an empty list reads, credits and saves nothing', async () => {
    const { wallets, creditWallet, adapter } = setup();

    await expect(
      adapter.creditWalletTx(ctx, wallet(), []),
    ).resolves.toBeUndefined();

    expect(wallets.findActiveByIdTx).not.toHaveBeenCalled();
    expect(creditWallet.execute).not.toHaveBeenCalled();
    expect(wallets.saveWithMovementsTx).not.toHaveBeenCalled();
  });

  it('[JCE-08] creditWalletTx rejects with the error of the wallet credit and saves nothing', async () => {
    const { wallets, creditWallet, adapter } = setup();
    const failure = new Error('IOF rates');
    creditWallet.execute.mockRejectedValue(failure);

    await expect(
      adapter.creditWalletTx(ctx, wallet(), [received('mov-1', 600)]),
    ).rejects.toBe(failure);
    expect(wallets.saveWithMovementsTx).not.toHaveBeenCalled();
  });

  it('[JCE-08] dt22-obs: 600 received on 2026-12-07 into a real wallet at -500 since 2026-11-07 leaves 56.87 with the episode closed and saves OVERDRAFT_INTEREST 40.00, OVERDRAFT_IOF 3.13 and SETTLEMENT 600 in that order', async () => {
    const repository = new InMemoryWalletRepository();
    const overdrawn = Wallet.create({
      id: 'w1',
      userId: 'user-1',
      name: 'Nubank',
      balance: -500,
      createdAt: '2026-11-07T12:00:00.000Z',
      hasOverdraft: true,
      overdraftLimit: 1000,
      overdraftMonthlyRate: 0.08,
    });
    const iofByLaw = {
      getActiveIofRates: async () => ({
        periodicRate: 0.000082,
        fixedRate: 0.0038,
      }),
    };
    const adapter = CoreFinanceWalletGatewayAdapter.create(
      repository,
      CreditWalletUseCase.create(repository, iofByLaw, () => 'charge'),
    );

    await adapter.creditWalletTx(ctx, overdrawn, [received('mov-1', 600)]);

    expect(overdrawn.balance.value).toBe(56.87);
    expect(overdrawn.overdraftSince).toBeNull();
    expect(
      (await repository.listMovements('w1', 'user-1')).map((movement) => [
        movement.refType,
        movement.amount.value,
      ]),
    ).toStrictEqual([
      ['OVERDRAFT_INTEREST', 40],
      ['OVERDRAFT_IOF', 3.13],
      ['SETTLEMENT', 600],
    ]);
  });
});
