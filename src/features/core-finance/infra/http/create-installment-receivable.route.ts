import { HttpHandler, HttpMethod, Route } from '@/shared/http/route';
import { Middleware } from '@/shared/http/middleware';
import { ReceivableController } from '@/features/core-finance/receivables/infra/http/receivable.controller';

/**
 * @swagger
 * /api/receivable/installment:
 *   post:
 *     summary: Cria uma receita parcelada (entrada recebida exige walletId).
 *     tags: [Receivable]
 *     security: [{ sessionCookieAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [amount, dueDate, installments]
 *             properties:
 *               personId: { type: string }
 *               amount: { type: number }
 *               dueDate: { type: string, description: "A data da compra (YYYY-MM-DD). O vencimento de cada parcela vai em installments[].dueDate." }
 *               categoryDescriptionEnum: { type: string }
 *               isFixedCost: { type: boolean }
 *               period: { type: string }
 *               frequency: { type: number }
 *               installments: { type: array, items: { type: object, required: [amount, dueDate], properties: { amount: { type: number }, dueDate: { type: string } } } }
 *               entry: { type: object, required: [amount, paymentDate, paymentMethodDescriptionEnum], properties: { amount: { type: number }, paymentDate: { type: string }, paymentMethodDescriptionEnum: { type: string }, walletId: { type: string } } }
 *     responses:
 *       201: { $ref: '#/components/responses/CreateTransactionResultResponse' }
 *       400: { $ref: '#/components/responses/TransactionInstallmentBadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/UserDisabled' }
 *       404: { $ref: '#/components/responses/WalletNotFound' }
 *       422: { $ref: '#/components/responses/TransactionInvalidFixedCost' }
 *       500: { $ref: '#/components/responses/InternalServerError' }
 */
export class CreateInstallmentReceivableRoute implements Route {
  public readonly method: HttpMethod = 'post';
  public readonly path: string = 'receivable/installment';
  public readonly handler: HttpHandler;

  private constructor(
    controller: ReceivableController,
    public readonly middlewares: Middleware[] = [],
  ) {
    this.handler = controller.createInstallment;
  }

  public static create(
    controller: ReceivableController,
    middlewares: Middleware[] = [],
  ): CreateInstallmentReceivableRoute {
    return new CreateInstallmentReceivableRoute(controller, middlewares);
  }
}
