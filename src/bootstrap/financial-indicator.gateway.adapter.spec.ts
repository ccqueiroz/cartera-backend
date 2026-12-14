import { FinancialIndicatorGatewayAdapter } from '@/bootstrap/financial-indicator.gateway.adapter';
import { FinancialIndicator } from '@/features/financial-indicator/domain/financial-indicator.entity';
import { FinancialIndicatorDescriptionEnum } from '@/features/financial-indicator/domain/enums/financial-indicator-description.enum';
import { FinancialIndicatorPeriodEnum } from '@/features/financial-indicator/domain/enums/financial-indicator-period.enum';

function adapterOver(indicator: FinancialIndicator | null) {
  const findActive = {
    execute: async ({ descriptionEnum }: { descriptionEnum: string }) =>
      descriptionEnum === FinancialIndicatorDescriptionEnum.IOF_CREDIT_PF
        ? indicator
        : null,
  };
  return FinancialIndicatorGatewayAdapter.create({ findActive } as never);
}

describe('FinancialIndicatorGatewayAdapter.getActiveIofRates', () => {
  it('[JCE-03] returns the periodic and the fixed parts of the active IOF_CREDIT_PF indicator, never its total', async () => {
    const indicator = FinancialIndicator.create({
      id: 'fi-1',
      name: 'IOF Crédito (PF)',
      descriptionEnum: FinancialIndicatorDescriptionEnum.IOF_CREDIT_PF,
      period: FinancialIndicatorPeriodEnum.DAILY,
      periodicRate: 0.0001,
      fixedRate: 0.005,
      refPeriodYear: 2026,
      active: true,
      createdAt: '2026-06-17T00:00:00.000Z',
    });

    await expect(
      adapterOver(indicator).getActiveIofRates(),
    ).resolves.toStrictEqual({ periodicRate: 0.0001, fixedRate: 0.005 });
  });

  it('[JCE-03] falls back to 0.000082 and 0.0038 without an active indicator', async () => {
    await expect(adapterOver(null).getActiveIofRates()).resolves.toStrictEqual({
      periodicRate: 0.000082,
      fixedRate: 0.0038,
    });
  });

  it('[JCE-03] T1-M5 keeps a zero fixed part of the active indicator instead of the 0.0038 fallback', async () => {
    const indicator = FinancialIndicator.create({
      id: 'fi-2',
      name: 'IOF Crédito (PF)',
      descriptionEnum: FinancialIndicatorDescriptionEnum.IOF_CREDIT_PF,
      period: FinancialIndicatorPeriodEnum.DAILY,
      periodicRate: 0.0001,
      fixedRate: 0,
      refPeriodYear: 2026,
      active: true,
      createdAt: '2026-06-17T00:00:00.000Z',
    });

    await expect(
      adapterOver(indicator).getActiveIofRates(),
    ).resolves.toStrictEqual({ periodicRate: 0.0001, fixedRate: 0 });
  });
});
