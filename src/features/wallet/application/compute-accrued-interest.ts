import { Wallet } from '@/features/wallet/domain/wallet.entity';
import { WalletMovement } from '@/features/wallet/domain/wallet-movement.entity';
import {
  WalletMovementDirectionEnum,
  WalletMovementRefTypeEnum,
} from '@/features/wallet/domain/enums/wallet-movement.enums';
import {
  addDays,
  listDays,
  OverdraftDay,
  overdraftIof,
  overdraftInterest,
} from '@/features/wallet/domain/overdraft.service';
import { IofRates } from '@/features/wallet/domain/ports/financial-indicator.gateway.port';

function signedDelta(movement: WalletMovement): number {
  const sign =
    movement.direction === WalletMovementDirectionEnum.CREDIT ? 1 : -1;
  return sign * movement.amount.value;
}

function isCharge(movement: WalletMovement): boolean {
  return (
    movement.refType === WalletMovementRefTypeEnum.OVERDRAFT_INTEREST ||
    movement.refType === WalletMovementRefTypeEnum.OVERDRAFT_IOF
  );
}

/** Ordem do mesmo dia pelo `createdAt` (decisão 8): o extrato não ordena o mesmo dia. */
function isUpTo(movement: WalletMovement, limit: WalletMovement): boolean {
  if (movement.occurredAt !== limit.occurredAt)
    return movement.occurredAt < limit.occurredAt;
  return movement.toPersistence().createdAt <= limit.toPersistence().createdAt;
}

/**
 * Juros e IOF do cheque acumulados em read-time (W14), separados: reconstrói a
 * série diária do saldo devedor desde `overdraftSince` pelo replay dos
 * movimentos. O último encargo do episódio (maior `occurredAt` e, no mesmo dia,
 * maior `createdAt`, porque o extrato não ordena o mesmo dia) dá a base, e o dia
 * dele conta só o que passa dela, para não recobrar o que já foi capitalizado.
 * A carência isenta só os juros; o IOF conta desde `since + 1`. Sem episódio
 * aberto ⇒ 0 nos dois.
 */
export function computeAccruedInterest(input: {
  wallet: Wallet;
  movements: WalletMovement[];
  today: string;
  iofRates: IofRates;
}): { interest: number; iof: number } {
  const { wallet, movements, today, iofRates } = input;
  const since = wallet.overdraftSince;
  const config = wallet.overdraftConfig;
  if (since === null || config === null) return { interest: 0, iof: 0 };

  const { monthlyRate, graceDays } = config;
  const episodeMovements = movements.filter((m) => m.occurredAt >= since);
  const totalEpisodeDelta = episodeMovements.reduce(
    (sum, m) => sum + signedDelta(m),
    0,
  );
  const balanceBeforeEpisode = Number(
    (wallet.balance.value - totalEpisodeDelta).toFixed(2),
  );
  const owedAfter = (upToMovements: WalletMovement[]): number =>
    Math.max(
      0,
      -(
        balanceBeforeEpisode +
        upToMovements.reduce((sum, m) => sum + signedDelta(m), 0)
      ),
    );

  const lastCharge = episodeMovements
    .filter(isCharge)
    .reduce<WalletMovement | null>(
      (last, m) => (last === null || !isUpTo(m, last) ? m : last),
      null,
    );
  const base =
    lastCharge === null
      ? 0
      : owedAfter(episodeMovements.filter((m) => isUpTo(m, lastCharge)));

  const episodeDays = (firstDay: string): OverdraftDay[] => {
    const start =
      lastCharge !== null && lastCharge.occurredAt >= firstDay
        ? lastCharge.occurredAt
        : firstDay;
    return listDays(start, today).map((day) => {
      const owed = owedAfter(
        episodeMovements.filter((m) => m.occurredAt <= day),
      );
      const isLastChargeDay =
        lastCharge !== null && day === lastCharge.occurredAt;
      return {
        owed,
        counted: isLastChargeDay ? Math.max(0, owed - base) : owed,
      };
    });
  };

  return {
    interest: overdraftInterest(
      episodeDays(addDays(since, graceDays + 1)),
      monthlyRate,
    ),
    iof: overdraftIof(episodeDays(addDays(since, 1)), iofRates, base),
  };
}
