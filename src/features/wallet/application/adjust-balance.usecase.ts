import { civilDateInSaoPaulo } from '@/shared/kernel/civil-date';
import { Wallet, WalletOutput } from '@/features/wallet/domain/wallet.entity';
import {
  WalletMovement,
  WalletMovementOutput,
} from '@/features/wallet/domain/wallet-movement.entity';
import {
  WalletMovementDirectionEnum,
  WalletMovementRefTypeEnum,
} from '@/features/wallet/domain/enums/wallet-movement.enums';
import {
  WalletMutation,
  WalletRepository,
} from '@/features/wallet/domain/ports/wallet.repository.port';
import { FinancialIndicatorGateway } from '@/features/wallet/domain/ports/financial-indicator.gateway.port';
import { CreditWalletUseCase } from '@/features/wallet/application/credit-wallet.usecase';
import {
  collectBalanceWarnings,
  WalletWarning,
} from '@/features/wallet/domain/wallet-warnings';
import { Money } from '@/shared/kernel/value-objects/money.vo';
import {
  DuplicateEntityError,
  EntityNotFoundError,
  ValidationError,
} from '@/shared/kernel/errors/domain.error';
import { ErrorCode } from '@/shared/kernel/errors/error-code';

export enum WalletAdjustOperation {
  DEPOSIT = 'DEPOSIT',
  WITHDRAW = 'WITHDRAW',
}

interface AdjustBalanceInput {
  userId: string;
  id: string;
  operation: WalletAdjustOperation;
  amount: number;
  occurredAt?: string;
}

export interface AdjustBalanceResult {
  wallet: WalletOutput;
  movements: WalletMovementOutput[];
  warnings: WalletWarning[];
}

export class AdjustBalanceUseCase {
  private constructor(
    private readonly repository: WalletRepository,
    private readonly credit: CreditWalletUseCase,
    private readonly generateId: () => string,
    private readonly now: () => string,
  ) {}

  public static create(
    repository: WalletRepository,
    indicatorGateway: FinancialIndicatorGateway,
    generateId: () => string,
    now: () => string,
  ): AdjustBalanceUseCase {
    return new AdjustBalanceUseCase(
      repository,
      CreditWalletUseCase.create(repository, indicatorGateway, generateId),
      generateId,
      now,
    );
  }

  public async execute(
    input: AdjustBalanceInput,
  ): Promise<AdjustBalanceResult> {
    if (!(input.amount > 0))
      throw new ValidationError(ErrorCode.INVALID_WALLET_ADJUST_AMOUNT);

    // O `fn` roda de novo a cada tentativa da transação: ids, horário e movimentos nascem dentro dele.
    return this.repository.mutate(input.id, input.userId, (loaded) =>
      this.adjust(this.assertOwned(loaded), input),
    );
  }

  private async adjust(
    wallet: Wallet,
    input: AdjustBalanceInput,
  ): Promise<WalletMutation<AdjustBalanceResult>> {
    const timestamp = this.now();
    const occurredAt = input.occurredAt ?? civilDateInSaoPaulo(timestamp);
    const amount = Money.create(input.amount);
    const movements: WalletMovement[] = [];

    if (input.operation === WalletAdjustOperation.WITHDRAW) {
      wallet.debit(amount, occurredAt, timestamp);
      movements.push(
        this.movement(wallet, {
          direction: WalletMovementDirectionEnum.DEBIT,
          amount,
          refType: WalletMovementRefTypeEnum.ADJUST,
          occurredAt,
          timestamp,
        }),
      );
    } else {
      movements.push(
        ...(await this.credit.execute(wallet, amount, occurredAt, timestamp)),
      );
      movements.push(
        this.movement(wallet, {
          direction: WalletMovementDirectionEnum.CREDIT,
          amount,
          refType: WalletMovementRefTypeEnum.ADJUST,
          occurredAt,
          timestamp,
        }),
      );
    }

    return {
      save: { wallet, movements },
      value: {
        wallet: wallet.toOutput(),
        movements: movements.map((movement) => movement.toOutput()),
        warnings: collectBalanceWarnings({
          isNegative: wallet.balance.isNegative(),
          exceedsLimit: wallet.exceedsOverdraftLimit(),
        }),
      },
    };
  }

  private movement(
    wallet: Wallet,
    input: {
      direction: WalletMovementDirectionEnum;
      amount: Money;
      refType: WalletMovementRefTypeEnum;
      occurredAt: string;
      timestamp: string;
    },
  ): WalletMovement {
    return WalletMovement.create({
      id: this.generateId(),
      userId: wallet.userId,
      walletId: wallet.id,
      direction: input.direction,
      amount: input.amount,
      refType: input.refType,
      refId: null,
      occurredAt: input.occurredAt,
      createdAt: input.timestamp,
    });
  }

  private assertOwned(wallet: Wallet | null): Wallet {
    if (!wallet) throw new EntityNotFoundError(ErrorCode.WALLET_NOT_FOUND);
    if (!wallet.isActive)
      throw new DuplicateEntityError(ErrorCode.WALLET_DELETED);
    return wallet;
  }
}
