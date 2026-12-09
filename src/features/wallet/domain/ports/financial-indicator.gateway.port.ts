/**
 * Porta que a wallet usa para ler taxas globais. O IOF do cheque-especial é
 * tributo federal (não é config por-carteira): vem do `Financial_Indicator`
 * ativo. O adapter (bootstrap) delega à feature financial-indicator — a wallet
 * nunca a importa direto.
 */
export interface IofRates {
  periodicRate: number;
  fixedRate: number;
}

export interface FinancialIndicatorGateway {
  /** A parte periódica e o adicional fixo do IOF vigente, nunca o total; sem indicador ativo, as reservas do overdraft-defaults. */
  getActiveIofRates(): Promise<IofRates>;
}
