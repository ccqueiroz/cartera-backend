import {
  IsArray,
  IsIn,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
} from 'class-validator';
import { errorCatalog } from '@/shared/kernel/errors/error-catalog';
import { ErrorCode } from '@/shared/kernel/errors/error-code';
import { PAYMENT_METHOD_ENUMS } from '@/features/core-finance/bills/infra/http/schemas/payment-method-enums';

export class GlobalSettleBillSchema {
  @IsString({
    message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_TEXT]({
      attribute: 'A carteira',
    }),
  })
  @IsNotEmpty({
    message: errorCatalog[ErrorCode.ATTRIBUTE_IS_REQUIRED_ON_PAYOFF]({
      attribute: 'A carteira',
    }),
  })
  walletId!: string;

  @IsISO8601(
    { strict: true },
    {
      message: errorCatalog[ErrorCode.ATTRIBUTE_IS_INVALID_FEMININE]({
        attribute: 'A data de pagamento',
      }),
    },
  )
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_DATE]({
      attribute: 'A data de pagamento',
    }),
  })
  paymentDate!: string;

  @IsIn(PAYMENT_METHOD_ENUMS, {
    message: errorCatalog[ErrorCode.INVALID_PAYMENT_METHOD](),
  })
  paymentMethodDescriptionEnum!: string;

  @IsOptional()
  @IsArray({
    message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_ID_LIST]({
      attribute: 'A seleção',
    }),
  })
  @IsString({
    each: true,
    message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_TEXT]({
      attribute: 'Cada id da seleção',
    }),
  })
  selection?: string[];

  @IsOptional()
  @IsNumber(
    {},
    {
      message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_NUMBER]({
        attribute: 'O valor pago',
      }),
    },
  )
  paidAmount?: number;
}
