import {
  WalletMovementSpec,
  SettlementMovementRef,
  SettlementWallet,
  WalletGateway,
  WalletTxContext,
} from '@/features/core-finance/shared/ports/wallet.gateway.port';
import { WalletRepository } from '@/features/wallet/domain/ports/wallet.repository.port';
import { Wallet } from '@/features/wallet/domain/wallet.entity';
import { WalletMovement } from '@/features/wallet/domain/wallet-movement.entity';
import { CreditWalletUseCase } from '@/features/wallet/application/credit-wallet.usecase';
import { Money } from '@/shared/kernel/value-objects/money.vo';

type WalletsInternal = Pick<
  WalletRepository,
  'findActiveByIdTx' | 'findLatestSettlementTx' | 'saveWithMovementsTx'
>;
type CreditWallet = Pick<CreditWalletUseCase, 'execute'>;

/**
 * Mora no bootstrap: core-finance e wallet não se importam — só o composition
 * root conhece os dois lados. Delega ao `internal` da wallet, a dona da coleção,
 * que lê e grava a carteira e o movimento no `ctx` do AtomicRunner; o adaptador
 * não toca o banco. Serve as duas direções (despesa debita / receita credita)
 * sem ramo por tipo.
 */
export class CoreFinanceWalletGatewayAdapter implements WalletGateway {
  private constructor(
    private readonly walletsInternal: WalletsInternal,
    private readonly creditWallet: CreditWallet,
  ) {}

  public static create(
    walletsInternal: WalletsInternal,
    creditWallet: CreditWallet,
  ): CoreFinanceWalletGatewayAdapter {
    return new CoreFinanceWalletGatewayAdapter(walletsInternal, creditWallet);
  }

  public async loadWalletTx(
    ctx: WalletTxContext,
    walletId: string,
    userId: string,
  ): Promise<SettlementWallet | null> {
    return this.walletsInternal.findActiveByIdTx(ctx, walletId, userId);
  }

  public async findLatestSettlementTx(
    ctx: WalletTxContext,
    leafId: string,
    userId: string,
  ): Promise<SettlementMovementRef | null> {
    const movement = await this.walletsInternal.findLatestSettlementTx(
      ctx,
      leafId,
      userId,
    );
    if (!movement) return null;
    const { walletId, amount } = movement.toPersistence();
    return { walletId, amount };
  }

  public async saveWalletTx(
    ctx: WalletTxContext,
    wallet: SettlementWallet,
    movements: WalletMovementSpec[],
  ): Promise<void> {
    await this.walletsInternal.saveWithMovementsTx(
      ctx,
      wallet as Wallet,
      // `with`, não `create`: o movimento de valor zero é gravado como antes, e o `create` recusa o zero.
      movements.map((spec) => WalletMovement.with(spec)),
    );
  }

  public async creditWalletTx(
    ctx: WalletTxContext,
    wallet: SettlementWallet,
    movements: WalletMovementSpec[],
  ): Promise<void> {
    if (movements.length === 0) return;
    const total = movements.reduce(
      (sum, spec) => sum.add(Money.create(spec.amount)),
      Money.zero(),
    );
    const [first] = movements;
    // Os encargos vêm da função de crédito da wallet e vão antes dos movimentos, na mesma gravação.
    const charges = await this.creditWallet.execute(
      wallet as Wallet,
      total,
      first.occurredAt,
      first.createdAt,
    );
    await this.walletsInternal.saveWithMovementsTx(ctx, wallet as Wallet, [
      ...charges,
      ...movements.map((spec) => WalletMovement.with(spec)),
    ]);
  }
}
