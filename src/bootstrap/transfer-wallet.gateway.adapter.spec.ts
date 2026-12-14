import { TransferWalletGatewayAdapter } from '@/bootstrap/transfer-wallet.gateway.adapter';
import { TransferTxContext } from '@/features/transfer/domain/ports/transfer.repository.port';
import { TransferMovement } from '@/features/transfer/domain/transfer-movement';
import { Wallet } from '@/features/wallet/domain/wallet.entity';
import { WalletMovement } from '@/features/wallet/domain/wallet-movement.entity';
import { CreditWalletUseCase } from '@/features/wallet/application/credit-wallet.usecase';
import { InMemoryWalletRepository } from '@/features/wallet/infra/persistence/in-memory-wallet.repository';

const ctx = { txn: {} } as TransferTxContext;

function setup() {
  const wallets = {
    findActiveByIdTx: jest.fn(),
    saveWithMovementsTx: jest.fn().mockResolvedValue(undefined),
  };
  const creditWallet = { execute: jest.fn().mockResolvedValue([]) };
  const adapter = TransferWalletGatewayAdapter.create(wallets, creditWallet);
  return { wallets, creditWallet, adapter };
}

function wallet(): Wallet {
  return Wallet.create({
    id: 'w1',
    userId: 'user-1',
    name: 'Main',
    balance: 100,
    createdAt: '2026-06-01T00:00:00.000Z',
  });
}

const debit: TransferMovement = {
  id: 'mov-1',
  userId: 'user-1',
  walletId: 'w1',
  direction: 'DEBIT',
  amount: 30,
  refType: 'TRANSFER',
  refId: 'transfer-1',
  occurredAt: '2026-06-05',
  createdAt: '2026-06-05T10:00:00.000Z',
};

/** The destination side of a transfer of 600 made on 2026-12-07 at 15:00. */
const credit: TransferMovement = {
  ...debit,
  direction: 'CREDIT',
  amount: 600,
  occurredAt: '2026-12-07',
  createdAt: '2026-12-07T15:00:00.000Z',
};

describe('TransferWalletGatewayAdapter', () => {
  // A save that is not awaited leaves its rejection unhandled; one event-loop
  // turn lets Jest fail the case that dropped it instead of dying after the run.
  afterEach(() => new Promise((resolve) => setImmediate(resolve)));

  it('[CDC-10] loadWalletTx returns the wallet that findActiveByIdTx reads with the very ctx it receives, and null when the internal finds none', async () => {
    const { wallets, adapter } = setup();
    const loaded = wallet();
    wallets.findActiveByIdTx
      .mockResolvedValueOnce(loaded)
      .mockResolvedValueOnce(null);

    await expect(adapter.loadWalletTx(ctx, 'w1', 'user-1')).resolves.toBe(
      loaded,
    );
    expect(wallets.findActiveByIdTx).toHaveBeenCalledWith(ctx, 'w1', 'user-1');
    expect(wallets.findActiveByIdTx.mock.calls[0][0]).toBe(ctx);
    await expect(
      adapter.loadWalletTx(ctx, 'missing', 'user-1'),
    ).resolves.toBeNull();
  });

  it('[CDC-10] saveWalletTx saves the wallet and each TransferMovement as a WalletMovement with the same 9 fields through saveWithMovementsTx with the very ctx it receives', async () => {
    const { wallets, adapter } = setup();
    const saved = wallet();
    const movements: TransferMovement[] = [
      debit,
      { ...debit, id: 'mov-2', direction: 'CREDIT', amount: 12.5 },
    ];

    await adapter.saveWalletTx(ctx, saved, movements);

    expect(wallets.saveWithMovementsTx).toHaveBeenCalledTimes(1);
    const [passedCtx, passedWallet, passedMovements] =
      wallets.saveWithMovementsTx.mock.calls[0];
    expect(passedCtx).toBe(ctx);
    expect(passedWallet).toBe(saved);
    expect(
      passedMovements.map(
        (movement: unknown) => movement instanceof WalletMovement,
      ),
    ).toEqual([true, true]);
    expect(
      passedMovements.map((movement: WalletMovement) =>
        movement.toPersistence(),
      ),
    ).toEqual(movements);
  });

  it('[CDC-10] saveWalletTx rejects with the error that saveWithMovementsTx throws', async () => {
    const { wallets, adapter } = setup();
    const failure = new Error();
    wallets.saveWithMovementsTx.mockRejectedValue(failure);

    await expect(adapter.saveWalletTx(ctx, wallet(), [debit])).rejects.toBe(
      failure,
    );
  });

  it('[CDC-10] saveWalletTx awaits saveWithMovementsTx and rejects with the error of a rejection that already has a handler', async () => {
    const { wallets, adapter } = setup();
    const failure = new Error();
    const handled = Promise.reject(failure);
    handled.catch(() => undefined);
    wallets.saveWithMovementsTx.mockReturnValue(handled);

    await expect(adapter.saveWalletTx(ctx, wallet(), [debit])).rejects.toBe(
      failure,
    );
  });

  it('[JCE-09] creditWalletTx credits the sum through the wallet credit on the date and at the time of the first movement, and saves its charges and then the movements in one saveWithMovementsTx call with the very ctx it receives', async () => {
    const { wallets, creditWallet, adapter } = setup();
    const credited = wallet();
    const charges = [{ id: 'interest' }, { id: 'iof' }];
    creditWallet.execute.mockResolvedValue(charges);
    const movements = [
      { ...credit, amount: 200 },
      {
        ...credit,
        id: 'mov-2',
        amount: 300,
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

  it('[JCE-09] creditWalletTx with an empty list reads, credits and saves nothing', async () => {
    const { wallets, creditWallet, adapter } = setup();

    await expect(
      adapter.creditWalletTx(ctx, wallet(), []),
    ).resolves.toBeUndefined();

    expect(wallets.findActiveByIdTx).not.toHaveBeenCalled();
    expect(creditWallet.execute).not.toHaveBeenCalled();
    expect(wallets.saveWithMovementsTx).not.toHaveBeenCalled();
  });

  it('[JCE-09] creditWalletTx rejects with the error of the wallet credit and saves nothing', async () => {
    const { wallets, creditWallet, adapter } = setup();
    const failure = new Error('IOF rates');
    creditWallet.execute.mockRejectedValue(failure);

    await expect(adapter.creditWalletTx(ctx, wallet(), [credit])).rejects.toBe(
      failure,
    );
    expect(wallets.saveWithMovementsTx).not.toHaveBeenCalled();
  });

  it('[JCE-09] prova A: a transfer of 600 on 2026-12-07 into a real wallet at -500 since 2026-11-07 leaves 56.87 with the episode closed and saves OVERDRAFT_INTEREST 40.00, OVERDRAFT_IOF 3.13 and TRANSFER 600 in that order', async () => {
    const repository = new InMemoryWalletRepository();
    const destination = Wallet.create({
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
    const adapter = TransferWalletGatewayAdapter.create(
      repository,
      CreditWalletUseCase.create(repository, iofByLaw, () => 'charge'),
    );

    await adapter.creditWalletTx(ctx, destination, [credit]);

    expect(destination.balance.value).toBe(56.87);
    expect(destination.overdraftSince).toBeNull();
    expect(
      (await repository.listMovements('w1', 'user-1')).map((movement) => [
        movement.refType,
        movement.amount.value,
      ]),
    ).toStrictEqual([
      ['OVERDRAFT_INTEREST', 40],
      ['OVERDRAFT_IOF', 3.13],
      ['TRANSFER', 600],
    ]);
  });
});
