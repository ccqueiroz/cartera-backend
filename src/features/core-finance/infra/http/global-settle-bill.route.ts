import { HttpHandler, HttpMethod, Route } from '@/shared/http/route';
import { Middleware } from '@/shared/http/middleware';
import { BillController } from '@/features/core-finance/bills/infra/http/bill.controller';

/**
 * @swagger
 * /api/bill/{bill_id}/global-settlement:
 *   patch:
 *     parameters:
 *       - in: path
 *         name: bill_id
 *         required: true
 *         schema: { type: string }
 *     summary: Quitacao global (debito total + um movimento por folha).
 *     tags: [Bill]
 *     security: [{ sessionCookieAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [walletId, paymentDate, paymentMethodDescriptionEnum]
 *             properties:
 *               walletId: { type: string }
 *               paymentDate: { type: string }
 *               paymentMethodDescriptionEnum:
 *                 $ref: '#/components/schemas/PaymentMethodDescriptionEnum'
 *               selection: { type: array, items: { type: string } }
 *               paidAmount: { type: number }
 *     responses:
 *       200: { $ref: '#/components/responses/SettleTransactionResultResponse' }
 *       400: { $ref: '#/components/responses/TransactionSettleBadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/UserDisabled' }
 *       404: { $ref: '#/components/responses/TransactionOrWalletNotFound' }
 *       422: { $ref: '#/components/responses/GlobalSettlementAlreadyPaid' }
 *       500: { $ref: '#/components/responses/InternalServerError' }
 */
export class GlobalSettleBillRoute implements Route {
  public readonly method: HttpMethod = 'patch';
  public readonly path: string = 'bill/:bill_id/global-settlement';
  public readonly handler: HttpHandler;

  private constructor(
    controller: BillController,
    public readonly middlewares: Middleware[] = [],
  ) {
    this.handler = controller.globalSettlement;
  }

  public static create(
    controller: BillController,
    middlewares: Middleware[] = [],
  ): GlobalSettleBillRoute {
    return new GlobalSettleBillRoute(controller, middlewares);
  }
}
