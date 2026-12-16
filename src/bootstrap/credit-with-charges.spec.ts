import { creditWithChargesTx } from '@/bootstrap/credit-with-charges';
import { Wallet } from '@/features/wallet/domain/wallet.entity';
import { WalletMovement } from '@/features/wallet/domain/wallet-movement.entity';
import { AtomicContext } from '@/shared/database/atomic-runner';
import { ErrorCode } from '@/shared/kernel/errors/error-code';
import { Money } from '@/shared/kernel/value-objects/money.vo';

const ctx = { txn: {} } as AtomicContext;

/** A credit received on 2026-12-07 at 15:00, with the fields the glue reads. */
const received = (id: string, amount: number) => ({
  id,
  amount,
  occurredAt: '2026-12-07',
  createdAt: '2026-12-07T15:00:00.000Z',
});
type Received = ReturnType<typeof received>;

function wallet(): Wallet {
  return Wallet.create({
    id: 'w1',
    userId: 'user-1',
    name: 'Main',
    balance: 100,
    createdAt: '2026-06-01T00:00:00.000Z',
  });
}

function setup() {
  const wallets = {
    saveWithMovementsTx: jest.fn().mockResolvedValue(undefined),
  };
  const creditWallet = { execute: jest.fn().mockResolvedValue([]) };
  const toWalletMovements = jest.fn((movements: Received[]) =>
    movements.map(
      (movement) => ({ converted: movement.id } as unknown as WalletMovement),
    ),
  );
  const credit = (movements: Received[], credited = wallet()) =>
    creditWithChargesTx(
      wallets,
      creditWallet,
      ctx,
      credited,
      movements,
      toWalletMovements,
    );
  return { wallets, creditWallet, toWalletMovements, credit };
}

describe('creditWithChargesTx', () => {
  it('[C1] credits the sum of 100.10 and 50.05 once through the wallet credit, on the date and at the time of the first movement', async () => {
    const { creditWallet, credit } = setup();
    const credited = wallet();
    const later = {
      occurredAt: '2026-12-08',
      createdAt: '2026-12-08T09:00:00.000Z',
    };

    await credit(
      [received('mov-1', 100.1), { ...received('mov-2', 50.05), ...later }],
      credited,
    );

    expect(creditWallet.execute).toHaveBeenCalledTimes(1);
    expect(creditWallet.execute.mock.calls[0][0]).toBe(credited);
    expect(creditWallet.execute.mock.calls[0].slice(1)).toStrictEqual([
      Money.create(150.15),
      '2026-12-07',
      '2026-12-07T15:00:00.000Z',
    ]);
  });

  it('[C1] saves the charges and then the converted movements in one saveWithMovementsTx call with the very ctx and wallet it receives', async () => {
    const { wallets, creditWallet, toWalletMovements, credit } = setup();
    const credited = wallet();
    creditWallet.execute.mockResolvedValue([{ id: 'interest' }, { id: 'iof' }]);
    const movements = [received('mov-1', 200), received('mov-2', 300)];

    await credit(movements, credited);

    expect(toWalletMovements.mock.calls).toStrictEqual([[movements]]);
    expect(wallets.saveWithMovementsTx).toHaveBeenCalledTimes(1);
    const [passedCtx, passedWallet, saved] =
      wallets.saveWithMovementsTx.mock.calls[0];
    expect(passedCtx).toBe(ctx);
    expect(passedWallet).toBe(credited);
    expect(saved).toStrictEqual([
      { id: 'interest' },
      { id: 'iof' },
      { converted: 'mov-1' },
      { converted: 'mov-2' },
    ]);
  });

  it('[C1] an empty list calls neither the wallet credit, the conversion nor the save, which a one-movement list then calls once each on the same doubles', async () => {
    const { wallets, creditWallet, toWalletMovements, credit } = setup();
    const calls = () => [
      creditWallet.execute.mock.calls.length,
      toWalletMovements.mock.calls.length,
      wallets.saveWithMovementsTx.mock.calls.length,
    ];

    await expect(credit([])).resolves.toBeUndefined();
    expect(calls()).toStrictEqual([0, 0, 0]);

    // The same doubles answer a one-movement list, so the silence above is the early exit.
    await credit([received('mov-1', 10)]);
    expect(calls()).toStrictEqual([1, 1, 1]);
  });

  it('[C1] rejects with the error of the wallet credit and saves nothing', async () => {
    const { wallets, creditWallet, credit } = setup();
    const failure = new Error('IOF rates');
    creditWallet.execute.mockRejectedValue(failure);

    await expect(credit([received('mov-1', 600)])).rejects.toBe(failure);
    expect(wallets.saveWithMovementsTx).not.toHaveBeenCalled();
  });

  it('[C1] a negative amount rejects with MONEY_NEGATIVE before the wallet credit and saves nothing', async () => {
    const { wallets, creditWallet, credit } = setup();

    await expect(
      credit([received('mov-1', 100), received('mov-2', -30)]),
    ).rejects.toMatchObject({ code: ErrorCode.MONEY_NEGATIVE });
    expect(creditWallet.execute).not.toHaveBeenCalled();
    expect(wallets.saveWithMovementsTx).not.toHaveBeenCalled();
  });
});
