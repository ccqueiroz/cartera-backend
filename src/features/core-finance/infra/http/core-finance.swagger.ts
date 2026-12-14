/**
 * @swagger
 * components:
 *   schemas:
 *     TransactionOutput:
 *       type: object
 *       required: [id, parentId, rootId, userId, personId, type, amount, currentAmount, paidAmount, dueDate, paymentDate, paid, paymentStatus, paymentMethodDescriptionEnum, refMonthDueDate, refYearDueDate, refMonthPaymentDate, refYearPaymentDate, totalInterest, paymentVariance, effectiveRate, paidInstallmentsCount, firstInstallment, categoryDescriptionEnum, categoryGroup, isFixedCost, period, frequency, rootIsFixedCost, rootHasInstallments, hasChildren, origin, reversed, deleted, createdAt]
 *       properties:
 *         id: { type: string }
 *         parentId: { type: string, nullable: true }
 *         rootId: { type: string }
 *         userId: { type: string }
 *         personId: { type: string }
 *         type: { type: string, enum: [BILLS, RECEIVABLES] }
 *         amount: { type: number }
 *         currentAmount: { type: number }
 *         paidAmount: { type: number }
 *         dueDate: { type: string }
 *         paymentDate: { type: string, nullable: true }
 *         paid: { type: boolean }
 *         paymentStatus: { $ref: '#/components/schemas/PaymentStatusDescriptionEnum' }
 *         paymentMethodDescriptionEnum: { type: string, nullable: true }
 *         refMonthDueDate: { type: number }
 *         refYearDueDate: { type: number }
 *         refMonthPaymentDate: { type: number, nullable: true }
 *         refYearPaymentDate: { type: number, nullable: true }
 *         totalInterest: { type: number }
 *         paymentVariance: { type: number }
 *         effectiveRate: { type: number }
 *         paidInstallmentsCount: { type: number }
 *         firstInstallment: { type: boolean }
 *         categoryDescriptionEnum: { type: string, nullable: true }
 *         categoryGroup: { type: string, nullable: true }
 *         isFixedCost: { type: boolean }
 *         period: { type: string, nullable: true, enum: [WEEK, MONTH, YEAR, null] }
 *         frequency: { type: number, nullable: true }
 *         rootIsFixedCost: { type: boolean }
 *         rootHasInstallments: { type: boolean }
 *         hasChildren: { type: boolean }
 *         origin: { type: string, enum: [MANUAL, CARD_PURCHASE, CARD_INVOICE, SHOPPING_LIST, RECURRENCE, IMPORT] }
 *         reversed: { type: boolean }
 *         deleted: { type: boolean }
 *         createdAt: { type: string }
 *     TransactionDetail:
 *       type: object
 *       required: [node, children]
 *       properties:
 *         node: { $ref: '#/components/schemas/TransactionOutput' }
 *         children:
 *           type: array
 *           items: { $ref: '#/components/schemas/TransactionOutput' }
 *     SettleTransactionResult:
 *       type: object
 *       required: [root, wallet, warnings]
 *       properties:
 *         root: { $ref: '#/components/schemas/TransactionOutput' }
 *         wallet: { $ref: '#/components/schemas/WalletBalanceView' }
 *         warnings:
 *           type: array
 *           items: { $ref: '#/components/schemas/BalanceWarning' }
 *     CreateTransactionResult:
 *       type: object
 *       required: [root]
 *       properties:
 *         root: { $ref: '#/components/schemas/TransactionOutput' }
 *         wallet: { $ref: '#/components/schemas/WalletBalanceView' }
 *         warnings:
 *           type: array
 *           items: { $ref: '#/components/schemas/BalanceWarning' }
 *   responses:
 *     TransactionOutputResponse:
 *       description: Transação.
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [data]
 *             properties:
 *               data: { $ref: '#/components/schemas/TransactionOutput' }
 *     TransactionDetailResponse:
 *       description: Transação com as filhas imediatas.
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [data]
 *             properties:
 *               data: { $ref: '#/components/schemas/TransactionDetail' }
 *     TransactionNotFound:
 *       description: Transação não encontrada.
 *       content:
 *         application/json:
 *           schema:
 *             allOf: [{ $ref: '#/components/schemas/ErrorResponse' }, { properties: { code: { enum: [TRANSACTION_NOT_FOUND] } } }]
 *     TransactionEditBadRequest:
 *       description: Dados inválidos para editar a transação.
 *       content:
 *         application/json:
 *           schema:
 *             allOf:
 *               - $ref: '#/components/schemas/ErrorResponse'
 *               - properties:
 *                   code:
 *                     enum:
 *                       - CATEGORY_NOT_FOUND
 *                       - MONEY_NEGATIVE
 *                       - VALIDATION_FAILED
 *     SettleTransactionResultResponse:
 *       description: Resultado da liquidação da parcela.
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [data]
 *             properties:
 *               data: { $ref: '#/components/schemas/SettleTransactionResult' }
 *     TransactionOrWalletNotFound:
 *       description: Transação ou carteira não encontrada.
 *       content:
 *         application/json:
 *           schema:
 *             allOf:
 *               - $ref: '#/components/schemas/ErrorResponse'
 *               - properties:
 *                   code:
 *                     enum:
 *                       - TRANSACTION_NOT_FOUND
 *                       - WALLET_NOT_FOUND
 *     TransactionReverseRefused:
 *       description: Estorno recusado para a transação.
 *       content:
 *         application/json:
 *           schema:
 *             allOf:
 *               - $ref: '#/components/schemas/ErrorResponse'
 *               - properties:
 *                   code:
 *                     enum:
 *                       - SETTLEMENT_MOVEMENT_NOT_FOUND
 *     TransactionSettleBadRequest:
 *       description: Dados inválidos para liquidar a transação.
 *       content:
 *         application/json:
 *           schema:
 *             allOf:
 *               - $ref: '#/components/schemas/ErrorResponse'
 *               - properties:
 *                   code:
 *                     enum:
 *                       - MONEY_NEGATIVE
 *                       - MOVEMENT_DATE_IN_FUTURE
 *                       - PAYMENT_METHOD_NOT_FOUND
 *                       - VALIDATION_FAILED
 *     TransactionSettleRefused:
 *       description: Liquidação recusada para a transação.
 *       content:
 *         application/json:
 *           schema:
 *             allOf:
 *               - $ref: '#/components/schemas/ErrorResponse'
 *               - properties:
 *                   code:
 *                     enum:
 *                       - TRANSACTION_ALREADY_PAID
 *                       - TRANSACTION_SETTLE_ON_INTERNAL
 *     CreateTransactionResultResponse:
 *       description: Transação criada.
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [data]
 *             properties:
 *               data: { $ref: '#/components/schemas/CreateTransactionResult' }
 *     GlobalSettlementAlreadyPaid:
 *       description: Quitação global recusada porque uma parcela pedida já está paga.
 *       content:
 *         application/json:
 *           schema:
 *             allOf:
 *               - $ref: '#/components/schemas/ErrorResponse'
 *               - properties:
 *                   code:
 *                     enum:
 *                       - TRANSACTION_GLOBAL_SETTLEMENT_ALREADY_PAID
 *     TransactionCreateBadRequest:
 *       description: Dados inválidos para criar a transação.
 *       content:
 *         application/json:
 *           schema:
 *             allOf:
 *               - $ref: '#/components/schemas/ErrorResponse'
 *               - properties:
 *                   code:
 *                     enum:
 *                       - CATEGORY_NOT_FOUND
 *                       - MONEY_NEGATIVE
 *                       - MOVEMENT_DATE_IN_FUTURE
 *                       - PAYMENT_METHOD_NOT_FOUND
 *                       - VALIDATION_FAILED
 *     TransactionInstallmentBadRequest:
 *       description: Dados inválidos para criar a despesa parcelada.
 *       content:
 *         application/json:
 *           schema:
 *             allOf:
 *               - $ref: '#/components/schemas/ErrorResponse'
 *               - properties:
 *                   code:
 *                     enum:
 *                       - CATEGORY_NOT_FOUND
 *                       - MONEY_INVALID_NUMBER
 *                       - MONEY_NEGATIVE
 *                       - MOVEMENT_DATE_IN_FUTURE
 *                       - PAYMENT_METHOD_NOT_FOUND
 *                       - TRANSACTION_ENTRY_EXCEEDS_TOTAL
 *                       - VALIDATION_FAILED
 *     TransactionInvalidFixedCost:
 *       description: Custo fixo inválido para a transação.
 *       content:
 *         application/json:
 *           schema:
 *             allOf:
 *               - $ref: '#/components/schemas/ErrorResponse'
 *               - properties:
 *                   code:
 *                     enum:
 *                       - TRANSACTION_INVALID_FIXED_COST
 *     TransactionPageResponse:
 *       description: Página de transações.
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [data]
 *             properties:
 *               data:
 *                 allOf:
 *                   - $ref: '#/components/schemas/PageMeta'
 *                   - type: object
 *                     required: [content]
 *                     properties:
 *                       content:
 *                         type: array
 *                         items: { $ref: '#/components/schemas/TransactionOutput' }
 *   parameters:
 *     TransactionOrdering:
 *       name: ordering
 *       in: query
 *       required: false
 *       schema: { type: string, enum: [dueDate, paymentDate, amount, paidAmount] }
 *     TransactionSort:
 *       name: sort
 *       in: query
 *       required: false
 *       schema: { type: string, enum: [categoryDescriptionEnum, paymentMethodDescriptionEnum, paymentStatus] }
 *     TransactionSearchByDate:
 *       name: search_by_date
 *       in: query
 *       required: false
 *       schema: { type: string, enum: [dueDate, paymentDate] }
 */
export {};
