import { IofRates } from '@/features/wallet/domain/ports/financial-indicator.gateway.port';

/** O saldo devedor do fim do dia e a parte que conta nele: o saldo inteiro, salvo no dia do último encargo, que conta só o que passa da base. */
export interface OverdraftDay {
  owed: number;
  counted: number;
}

/** Juros sobre o que conta em cada dia, compostos por `(1 + monthlyRate)^(1/30)` ao dia, sem IOF nem teto; em centavos. */
export function overdraftInterest(
  days: OverdraftDay[],
  monthlyRate: number,
): number {
  const factor = Math.pow(1 + monthlyRate, 1 / 30);
  let compounded = 0;
  let previousCounted = 0;
  for (const day of days) {
    const draw = day.counted - previousCounted;
    compounded = (compounded + draw) * factor;
    previousCounted = day.counted;
  }
  const accrued = compounded - previousCounted;
  return Math.max(0, Number(accrued.toFixed(2)));
}

/** IOF da lei: `periodicRate` sobre o que conta em cada dia e `fixedRate` sobre os aumentos diários do saldo devedor, o do 1º dia contra a base; em centavos. */
export function overdraftIof(
  days: OverdraftDay[],
  rates: IofRates,
  base: number,
): number {
  let countedTotal = 0;
  let riseTotal = 0;
  let previousOwed = base;
  for (const day of days) {
    countedTotal += day.counted;
    riseTotal += Math.max(0, day.owed - previousOwed);
    previousOwed = day.owed;
  }
  const iof = rates.periodicRate * countedTotal + rates.fixedRate * riseTotal;
  return Number(iof.toFixed(2));
}

/**
 * Fator diário composto do cheque-especial (base FEBRABAN 2026, W13). O IOF
 * entra DIRETO no fator (fórmula literal): `f = 1 + i_m/30 + IOF_diário`.
 */
export function overdraftDailyFactor(
  monthlyRate: number,
  iofDailyRate: number,
): number {
  return 1 + monthlyRate / 30 + iofDailyRate;
}

/**
 * Juros acumulados sobre a série diária do saldo devedor (W13). Cada dia
 * compõe o devedor anterior e soma o novo saque (delta de principal) do dia,
 * ambos rendendo no dia. `jurosAcumulados = devedorCompostoAtéHoje − principalUsado`.
 * Para principal constante P por d dias equivale a `P × f^d − P`.
 */
export function accruedInterestFromOutstanding(
  outstandingByInterestDay: number[],
  monthlyRate: number,
  iofDailyRate: number,
): number {
  if (outstandingByInterestDay.length === 0) return 0;
  const factor = overdraftDailyFactor(monthlyRate, iofDailyRate);
  let compounded = 0;
  let previousPrincipal = 0;
  for (const principal of outstandingByInterestDay) {
    const draw = principal - previousPrincipal;
    compounded = (compounded + draw) * factor;
    previousPrincipal = principal;
  }
  const accrued = compounded - previousPrincipal;
  return Math.max(0, Number(accrued.toFixed(2)));
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function addDays(date: string, amount: number): string {
  const base = new Date(`${date}T00:00:00.000Z`);
  return new Date(base.getTime() + amount * MS_PER_DAY)
    .toISOString()
    .slice(0, 10);
}

/** Lista de datas `YYYY-MM-DD` de `from` a `to` inclusive; vazio se `from > to`. */
export function listDays(from: string, to: string): string[] {
  const days: string[] = [];
  let cursor = from;
  while (cursor <= to) {
    days.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return days;
}
