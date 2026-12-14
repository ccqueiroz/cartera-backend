import { WalletOutput } from '@/features/wallet/domain/wallet.entity';
import { WalletRepository } from '@/features/wallet/domain/ports/wallet.repository.port';
import { FinancialIndicatorGateway } from '@/features/wallet/domain/ports/financial-indicator.gateway.port';
import { computeAccruedInterest } from '@/features/wallet/application/compute-accrued-interest';
import { civilDateInSaoPaulo } from '@/shared/kernel/civil-date';
import { Money } from '@/shared/kernel/value-objects/money.vo';
import { applyListParams } from '@/shared/query/apply-list-params';
import { applyPagination } from '@/shared/query/apply-pagination';
import { Page, PaginationParams } from '@/shared/query/page';

interface ListWalletsInput {
  userId: string;
  params?: PaginationParams;
}

export class ListWalletsUseCase {
  private constructor(
    private readonly repository: WalletRepository,
    private readonly indicatorGateway: FinancialIndicatorGateway,
    private readonly now: () => string,
  ) {}

  public static create(
    repository: WalletRepository,
    indicatorGateway: FinancialIndicatorGateway,
    now: () => string,
  ): ListWalletsUseCase {
    return new ListWalletsUseCase(repository, indicatorGateway, now);
  }

  public async execute(input: ListWalletsInput): Promise<Page<WalletOutput>> {
    const { params = {} } = input;
    const wallets = await this.repository.listActiveByUser(input.userId);
    wallets.sort((a, b) => a.id.localeCompare(b.id));

    const today = civilDateInSaoPaulo(this.now());
    const needsAccrual = wallets.some((w) => w.overdraftSince !== null);
    const iofRates = needsAccrual
      ? await this.indicatorGateway.getActiveIofRates()
      : { periodicRate: 0, fixedRate: 0 };

    const outputs: WalletOutput[] = [];
    for (const wallet of wallets) {
      let accrued = 0;
      if (wallet.overdraftSince !== null) {
        const movements = await this.repository.listMovements(
          wallet.id,
          input.userId,
        );
        const charges = computeAccruedInterest({
          wallet,
          movements,
          today,
          iofRates,
        });
        accrued = Money.create(charges.interest + charges.iof).value;
      }
      outputs.push(wallet.toOutput(accrued));
    }

    return applyPagination(
      applyListParams(outputs, params),
      params.page,
      params.size,
      params.ordering ?? null,
    );
  }
}
