import { WalletRepository } from '@/features/wallet/domain/ports/wallet.repository.port';
import { Wallet } from '@/features/wallet/domain/wallet.entity';
import { WalletMovement } from '@/features/wallet/domain/wallet-movement.entity';
import { CreditWalletUseCase } from '@/features/wallet/application/credit-wallet.usecase';
import { AtomicContext } from '@/shared/database/atomic-runner';
import { Money } from '@/shared/kernel/value-objects/money.vo';

/**
 * A cola do crédito dos adaptadores do core-finance e da transferência, escrita
 * uma vez só: uma mudança numa cópia não chegava à outra. Cada adaptador passa a
 * conversão dele, porque o core-finance grava o movimento de valor zero e a
 * transferência não.
 */
export async function creditWithChargesTx<
  T extends { amount: number; occurredAt: string; createdAt: string },
>(
  walletsInternal: Pick<WalletRepository, 'saveWithMovementsTx'>,
  creditWallet: Pick<CreditWalletUseCase, 'execute'>,
  ctx: AtomicContext,
  wallet: Wallet,
  movements: T[],
  toWalletMovements: (movements: T[]) => WalletMovement[],
): Promise<void> {
  if (movements.length === 0) return;
  const total = movements.reduce(
    (sum, movement) => sum.add(Money.create(movement.amount)),
    Money.zero(),
  );
  const [first] = movements;
  // Os encargos vêm da função de crédito da wallet e vão antes dos movimentos, na mesma gravação.
  const charges = await creditWallet.execute(
    wallet,
    total,
    first.occurredAt,
    first.createdAt,
  );
  await walletsInternal.saveWithMovementsTx(ctx, wallet, [
    ...charges,
    ...toWalletMovements(movements),
  ]);
}
