import { WalletOutput } from '@/features/wallet/domain/wallet.entity';
import { WalletRepository } from '@/features/wallet/domain/ports/wallet.repository.port';
import { FinancialIndicatorGateway } from '@/features/wallet/domain/ports/financial-indicator.gateway.port';
import { computeAccruedInterest } from '@/features/wallet/application/compute-accrued-interest';
import { civilDateInSaoPaulo } from '@/shared/kernel/civil-date';
import { EntityNotFoundError } from '@/shared/kernel/errors/domain.error';
import { ErrorCode } from '@/shared/kernel/errors/error-code';
import { Money } from '@/shared/kernel/value-objects/money.vo';

interface GetWalletByIdInput {
  userId: string;
  id: string;
}

export class GetWalletByIdUseCase {
  private constructor(
    private readonly repository: WalletRepository,
    private readonly indicatorGateway: FinancialIndicatorGateway,
    private readonly now: () => string,
  ) {}

  public static create(
    repository: WalletRepository,
    indicatorGateway: FinancialIndicatorGateway,
    now: () => string,
  ): GetWalletByIdUseCase {
    return new GetWalletByIdUseCase(repository, indicatorGateway, now);
  }

  public async execute(input: GetWalletByIdInput): Promise<WalletOutput> {
    const wallet = await this.repository.findActiveById(input.id, input.userId);
    if (!wallet) throw new EntityNotFoundError(ErrorCode.WALLET_NOT_FOUND);

    let accrued = 0;
    if (wallet.overdraftSince !== null) {
      const movements = await this.repository.listMovements(
        input.id,
        input.userId,
      );
      const iofRates = await this.indicatorGateway.getActiveIofRates();
      const charges = computeAccruedInterest({
        wallet,
        movements,
        today: civilDateInSaoPaulo(this.now()),
        iofRates,
      });
      accrued = Money.create(charges.interest + charges.iof).value;
    }

    return wallet.toOutput(accrued);
  }
}
