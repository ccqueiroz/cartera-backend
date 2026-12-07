import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsISO8601,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Type,
  ValidateNested,
} from '@/packages/clients/class-validator';
import { errorCatalog } from '@/shared/kernel/errors/error-catalog';
import { ErrorCode } from '@/shared/kernel/errors/error-code';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

class CreateInstallmentBillItemSchema {
  @IsNumber(
    {},
    {
      message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_NUMBER]({
        attribute: 'O valor da parcela',
      }),
    },
  )
  amount!: number;

  @IsISO8601(
    { strict: true },
    {
      message: errorCatalog[ErrorCode.ATTRIBUTE_IS_INVALID_MASCULINE]({
        attribute: 'O vencimento da parcela',
      }),
    },
  )
  @Matches(DATE, {
    message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_DATE]({
      attribute: 'O vencimento da parcela',
    }),
  })
  dueDate!: string;
}

class CreateInstallmentBillEntrySchema {
  @IsNumber(
    {},
    {
      message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_NUMBER]({
        attribute: 'O valor da entrada',
      }),
    },
  )
  amount!: number;

  @IsISO8601(
    { strict: true },
    {
      message: errorCatalog[ErrorCode.ATTRIBUTE_IS_INVALID_FEMININE]({
        attribute: 'A data de pagamento da entrada',
      }),
    },
  )
  @Matches(DATE, {
    message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_DATE]({
      attribute: 'A data de pagamento da entrada',
    }),
  })
  paymentDate!: string;

  @IsString({
    message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_TEXT]({
      attribute: 'A forma de pagamento da entrada',
    }),
  })
  paymentMethodDescriptionEnum!: string;

  @IsOptional()
  @IsString({
    message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_TEXT]({
      attribute: 'A carteira da entrada',
    }),
  })
  walletId?: string;
}

export class CreateInstallmentBillSchema {
  @IsOptional()
  @IsString({
    message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_TEXT]({
      attribute: 'A pessoa',
    }),
  })
  personId?: string;

  @IsNumber(
    {},
    {
      message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_NUMBER]({
        attribute: 'O valor total',
      }),
    },
  )
  amount!: number;

  @IsISO8601(
    { strict: true },
    {
      message: errorCatalog[ErrorCode.ATTRIBUTE_IS_INVALID_FEMININE]({
        attribute: 'A data da compra',
      }),
    },
  )
  @Matches(DATE, {
    message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_DATE]({
      attribute: 'A data da compra',
    }),
  })
  dueDate!: string;

  @IsOptional()
  @IsString({
    message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_TEXT]({
      attribute: 'A categoria',
    }),
  })
  categoryDescriptionEnum?: string;

  @IsOptional()
  @IsBoolean({
    message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_BOOLEAN_MASCULINE]({
      attribute: 'O custo-fixo',
    }),
  })
  isFixedCost?: boolean;

  @IsOptional()
  @IsString({
    message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_TEXT]({
      attribute: 'O período',
    }),
  })
  period?: string;

  @IsOptional()
  @IsNumber(
    {},
    {
      message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_NUMBER]({
        attribute: 'A frequência',
      }),
    },
  )
  frequency?: number;

  @IsArray({
    message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_LIST]({
      attribute: 'As parcelas',
    }),
  })
  @ArrayMinSize(1, {
    message: errorCatalog[ErrorCode.AT_LEAST_ONE_INSTALLMENT_REQUIRED](),
  })
  @ValidateNested({
    each: true,
    message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_OBJECT]({
      attribute: 'A parcela',
    }),
  })
  @Type(() => CreateInstallmentBillItemSchema)
  installments!: CreateInstallmentBillItemSchema[];

  @IsOptional()
  @IsObject({
    message: errorCatalog[ErrorCode.ATTRIBUTE_MUST_BE_OBJECT]({
      attribute: 'A entrada',
    }),
  })
  @ValidateNested({
    message: errorCatalog[ErrorCode.ATTRIBUTE_IS_INVALID_FEMININE]({
      attribute: 'A entrada',
    }),
  })
  @Type(() => CreateInstallmentBillEntrySchema)
  entry?: CreateInstallmentBillEntrySchema;
}
