import 'dotenv/config';
import { ApiExpress } from '@/shared/http/express/api.express';
import { makeHealthModule } from '@/features/health/health.factory';
import { makeCategoryModule } from '@/features/category/category.factory';
import { makePaymentMethodModule } from '@/features/payment-method/payment-method.factory';
import { makePaymentStatusModule } from '@/features/payment-status/payment-status.factory';
import { makePersonModule } from '@/features/person/person.factory';
import { makeAuthModule } from '@/features/auth/auth.factory';
import { makeWalletModule } from '@/features/wallet/wallet.factory';
import { makeTransferModule } from '@/features/transfer/transfer.factory';
import { makeFinancialIndicatorModule } from '@/features/financial-indicator/financial-indicator.factory';
import { PaymentMethodRepositoryFirestore } from '@/features/payment-method/infra/persistence/payment-method.repository.firestore';
import { CategoryRepositoryFirestore } from '@/features/category/infra/persistence/category.repository.firestore';
import { makeTransactionEngine } from '@/features/core-finance/transaction-engine/transaction-engine.factory';
import {
  TransactionType,
  TransactionTypeEnum,
} from '@/shared/kernel/enums/transaction-type.enum';
import { makeBillsModule } from '@/features/core-finance/bills/bills.factory';
import { makeReceivablesModule } from '@/features/core-finance/receivables/receivables.factory';
import { AtomicRunner } from '@/shared/database/atomic-runner';
import { CoreFinanceWalletGatewayAdapter } from '@/bootstrap/core-finance-wallet.gateway.adapter';
import { CoreFinanceCategoryGatewayAdapter } from '@/bootstrap/core-finance-category.gateway.adapter';
import { CoreFinancePaymentMethodGatewayAdapter } from '@/bootstrap/core-finance-payment-method.gateway.adapter';
import { TransferWalletGatewayAdapter } from '@/bootstrap/transfer-wallet.gateway.adapter';
import { TransferPaymentMethodGatewayAdapter } from '@/bootstrap/transfer-payment-method.gateway.adapter';
import { PersonGatewayAdapter } from '@/bootstrap/person.gateway.adapter';
import { WalletProvisionGatewayAdapter } from '@/bootstrap/wallet-provision.gateway.adapter';
import { FinancialIndicatorGatewayAdapter } from '@/bootstrap/financial-indicator.gateway.adapter';
import { AuthGatewayFirebase } from '@/features/person/infra/gateways/auth.gateway.firebase';
import { StorageGatewayFirebase } from '@/features/person/infra/gateways/storage.gateway.firebase';
import { clientFireBaseAdmin } from '@/packages/clients/firebase';
import { FirebaseStorageClient } from '@/packages/clients/firebase/firebase-storage.client';
import { AuthProviderGatewayFirebase } from '@/features/auth/infra/gateways/auth-provider.gateway.firebase';
import { VerifyTokenMiddleware } from '@/shared/http/express/middlewares/verify-token.middleware';
import { WinstonLogger } from '@/shared/logger/winston.logger';
import { RedisCacheRepository } from '@/shared/database/redis/cache.repository.redis';
import { clientRedis } from '@/shared/database/redis/redis.client';
import { CookiesMiddleware } from '@/shared/http/express/middlewares/cookies.middleware';
import { CorsMiddleware } from '@/shared/http/express/middlewares/cors.middleware';
import { IpControllMiddleware } from '@/shared/http/express/middlewares/ip-controll.middleware';
import { NormalizeIpHelper } from '@/shared/http/express/middlewares/normalize-ip';
import { ErrorMiddleware } from '@/shared/http/express/middlewares/error.middleware';
import { SwaggerSetup } from '@/shared/http/swagger/swagger-setup';

/**
 * Composition root da reescrita. Único lugar que conhece as factories e os
 * adapters concretos de `shared/`. Ordem: suporte → consumidores (a feature só é montada depois das que ela consome).
 */
function main(): void {
  const logger = new WinstonLogger();
  const cache = RedisCacheRepository.create(clientRedis, logger);

  const cookies = new CookiesMiddleware();
  const cors = CorsMiddleware.create();
  const ipControll = new IpControllMiddleware(new NormalizeIpHelper());
  const errorMiddleware = ErrorMiddleware.create(logger);
  const swaggerSetup = SwaggerSetup.create();

  const db = clientFireBaseAdmin.firestore();
  const firebaseAuth = clientFireBaseAdmin.auth();
  const authProviderGateway = AuthProviderGatewayFirebase.create(firebaseAuth);
  const authMiddleware = VerifyTokenMiddleware.create(authProviderGateway);

  const category = makeCategoryModule({ db, authMiddleware });
  const paymentMethod = makePaymentMethodModule({ db, authMiddleware });
  const paymentStatus = makePaymentStatusModule({ db, authMiddleware });

  const authGateway = AuthGatewayFirebase.create(firebaseAuth);
  const storageGateway = StorageGatewayFirebase.create(
    FirebaseStorageClient.create(clientFireBaseAdmin.storage().bucket()),
  );
  const person = makePersonModule({
    db,
    logger,
    authMiddleware,
    authGateway,
    storageGateway,
  });

  // Suporte: indicadores globais (IOF) e wallet, ambos abaixo do core e do auth.
  const financialIndicator = makeFinancialIndicatorModule({ db });
  const wallet = makeWalletModule({
    db,
    authMiddleware,
    financialIndicatorGateway: FinancialIndicatorGatewayAdapter.create(
      financialIndicator.internal,
    ),
  });

  // Transferência: consome wallet e payment-method via portas (adapters do bootstrap), após o suporte.
  const atomicRunner = AtomicRunner.create(db);
  const transfer = makeTransferModule({
    db,
    authMiddleware,
    atomicRunner,
    walletGateway: TransferWalletGatewayAdapter.create(
      wallet.internal.wallets,
      wallet.internal.creditWallet,
    ),
    paymentMethodGateway: TransferPaymentMethodGatewayAdapter.create(
      PaymentMethodRepositoryFirestore.create(db),
    ),
  });

  // Core-finance: o motor (in-context) é montado e injetado no condutor bills.
  // bills coordena motor + wallet atomicamente via AtomicRunner (porta de escrita no bootstrap).
  const makeEngineOfType = (type: TransactionType) =>
    makeTransactionEngine({
      db,
      type,
      categoryGateway: CoreFinanceCategoryGatewayAdapter.create(
        CategoryRepositoryFirestore.create(db),
      ),
      paymentMethodGateway: CoreFinancePaymentMethodGatewayAdapter.create(
        PaymentMethodRepositoryFirestore.create(db),
      ),
    });
  const coreFinanceWalletGateway = CoreFinanceWalletGatewayAdapter.create(
    wallet.internal.wallets,
    wallet.internal.creditWallet,
  );
  const bills = makeBillsModule({
    authMiddleware,
    engine: makeEngineOfType(TransactionTypeEnum.BILLS),
    atomicRunner,
    walletGateway: coreFinanceWalletGateway,
  });
  const receivables = makeReceivablesModule({
    authMiddleware,
    engine: makeEngineOfType(TransactionTypeEnum.RECEIVABLES),
    atomicRunner,
    walletGateway: coreFinanceWalletGateway,
  });

  // Ordem suporte → consumidor: auth consome person e wallet via portas (adapters do bootstrap).
  const auth = makeAuthModule({
    authMiddleware,
    authProviderGateway,
    personGateway: PersonGatewayAdapter.create(person.internal),
    walletProvisionGateway: WalletProvisionGatewayAdapter.create(
      wallet.internal,
    ),
    logger,
  });

  const api = ApiExpress.create({
    routes: [
      ...makeHealthModule(),
      ...category.routes,
      ...paymentMethod,
      ...paymentStatus,
      ...person.routes,
      ...wallet.routes,
      ...transfer,
      ...bills,
      ...receivables,
      ...auth,
    ],
    globalMiddlewares: [cookies, cors, ipControll],
    errorMiddleware,
    logger,
    cache,
    swaggerSetup,
  });

  const port = Number(process.env.PORT) || 8000;
  void api.start(port);
}

main();
