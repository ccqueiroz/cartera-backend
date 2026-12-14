import { Wallet } from '@/features/wallet/domain/wallet.entity';
import { WalletMovement } from '@/features/wallet/domain/wallet-movement.entity';
import {
  WalletMovementDirectionEnum,
  WalletMovementRefTypeEnum,
} from '@/features/wallet/domain/enums/wallet-movement.enums';
import { WalletRepository } from '@/features/wallet/domain/ports/wallet.repository.port';
import { FinancialIndicatorGateway } from '@/features/wallet/domain/ports/financial-indicator.gateway.port';
import { computeAccruedInterest } from '@/features/wallet/application/compute-accrued-interest';
import { Money } from '@/shared/kernel/value-objects/money.vo';
import { civilDateInSaoPaulo } from '@/shared/kernel/civil-date';
import { ValidationError } from '@/shared/kernel/errors/domain.error';
import { ErrorCode } from '@/shared/kernel/errors/error-code';

/**
 * Todo crédito numa carteira com episódio aberto cobra antes os juros e o IOF do
 * cheque até a data dele, credita e só então fecha o episódio se o saldo voltou a
 * ≥ 0. Devolve os encargos sem gravar: o chamador os grava antes dos movimentos
 * dele, na mesma gravação.
 */
export class CreditWalletUseCase {
  private constructor(
    private readonly repository: WalletRepository,
    private readonly indicatorGateway: FinancialIndicatorGateway,
    private readonly generateId: () => string,
  ) {}

  public static create(
    repository: WalletRepository,
    indicatorGateway: FinancialIndicatorGateway,
    generateId: () => string,
  ): CreditWalletUseCase {
    return new CreditWalletUseCase(repository, indicatorGateway, generateId);
  }

  public async execute(
    wallet: Wallet,
    amount: Money,
    occurredAt: string,
    updatedAt: string,
  ): Promise<WalletMovement[]> {
    // ponytail: lê o extrato inteiro da carteira a cada crédito num episódio aberto, e o replay é O(dias × movimentos); filtrar o listMovements por occurredAt >= since, com o índice de firestore.indexes.json:117-125, quando o extrato pesar.
    if (occurredAt > civilDateInSaoPaulo(updatedAt))
      throw new ValidationError(ErrorCode.MOVEMENT_DATE_IN_FUTURE);
    const charges =
      wallet.overdraftSince === null
        ? []
        : await this.chargeAccrued(wallet, occurredAt, updatedAt);
    wallet.credit(amount, updatedAt);
    wallet.closeOverdraftEpisode();
    return charges;
  }

  private async chargeAccrued(
    wallet: Wallet,
    occurredAt: string,
    updatedAt: string,
  ): Promise<WalletMovement[]> {
    const existing = await this.repository.listMovements(
      wallet.id,
      wallet.userId,
    );
    const iofRates = await this.indicatorGateway.getActiveIofRates();
    const accrued = computeAccruedInterest({
      wallet,
      movements: existing,
      today: occurredAt,
      iofRates,
    });
    const pending = [
      {
        value: accrued.interest,
        refType: WalletMovementRefTypeEnum.OVERDRAFT_INTEREST,
      },
      { value: accrued.iof, refType: WalletMovementRefTypeEnum.OVERDRAFT_IOF },
    ].filter((charge) => charge.value > 0);

    const movements: WalletMovement[] = [];
    for (const charge of pending) {
      const amount = Money.create(charge.value);
      wallet.debit(amount, occurredAt, updatedAt);
      movements.push(
        WalletMovement.create({
          id: this.generateId(),
          userId: wallet.userId,
          walletId: wallet.id,
          direction: WalletMovementDirectionEnum.DEBIT,
          amount,
          refType: charge.refType,
          refId: null,
          occurredAt,
          createdAt: updatedAt,
        }),
      );
    }
    return movements;
  }
}
