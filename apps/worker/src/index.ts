import { systemClock } from '@comprova/core'
import { providerRegistry } from '@comprova/billing-core'
import { initializeStripeProvider } from '@comprova/billing-stripe'
import { createDbPool, type DbPool } from '@comprova/db'
import { createLogger, type Logger } from '@comprova/observability'
import {
  makeDocumentAnalyzer,
  makeDocumentIntelligenceClient,
  makeNf3eFiscalAdapter,
} from '@comprova/providers'
import { EmailService, ResendEmailProvider, emailTick } from '@comprova/notifications'
import { workerEnvFromProcess, type WorkerEnv } from './config.js'
import { buildWorkerContext, hasStorageConfig, makeObjectStore } from './context.js'
import { runWorkerLifecycle } from './lifecycle.js'
import {
  startLoop,
  startConsumptionReconciliationLoop,
  startBillingReconciliationLoop,
  startEvidenceAnalysisLoop,
  startEvidenceRetentionLoop,
  startEvidenceVerificationLoop,
  startFiscalVerificationLoop,
  startHolderSubmissionProcessingLoop,
  startValidationRetentionLoop,
} from './loops.js'
import { deepEnrich, type DeepEnrichDeps } from './modules/deep-enrich/deep-enrich.service.js'
import { makeSigningKeyProvider } from '@comprova/api/services'

const LOG_BASE = { service: 'worker' }

const loadEnv = (): WorkerEnv | null => {
  try {
    return workerEnvFromProcess()
  } catch (error) {
    // Sem configuração válida não há recurso iniciado para limpar; registra e
    // encerra com erro (o processo não deve subir pela metade).
    const logger = createLogger({ level: 'error', base: LOG_BASE })
    logger.error(
      {
        error_name: error instanceof Error ? error.name : 'unknown',
        error_message: error instanceof Error ? error.message : String(error),
      },
      'worker failed to start: invalid configuration',
    )
    return null
  }
}

/**
 * Tenta encerrar todos os pools, sem que a falha de um impeça os demais.
 * Falhas são registradas no log e propagadas como um erro agregado somente
 * depois que todas as tentativas foram feitas.
 */
export const closePools = async (poolSet: Iterable<DbPool>, logger: Logger): Promise<void> => {
  const poolList = [...poolSet]
  const results = await Promise.allSettled(poolList.map((pool) => pool.end()))
  const failures: string[] = []
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      const message = result.reason instanceof Error ? result.reason.message : String(result.reason)
      failures.push(`pool #${index}: ${message}`)
    }
  })
  if (failures.length > 0) {
    logger.error({ failures }, 'worker pool close failures')
    throw new Error(`failed to close ${failures.length} pool(s): ${failures.join('; ')}`)
  }
}

const main = async (): Promise<void> => {
  const env = loadEnv()
  if (env === null) {
    process.exitCode = 1
    return
  }

  /**
   * Pretty no terminal quando não há arquivo configurado. Com LOG_FILE, mantém
   * JSON em stdout e no arquivo para o Filebeat decodificar os campos fiscais.
   */
  const logger = createLogger({
    level: env.logLevel,
    base: LOG_BASE,
    file: env.logFile,
    pretty: env.logFile === undefined && process.stdout.isTTY === true,
  })

  // Create signing key provider before starting lifecycle (it's async)
  const signingKeyProvider = await makeSigningKeyProvider({
    SIGNING_KEY_PROVIDER: env.signingKeyProvider ?? 'local',
    CREDENTIAL_SIGNING_KEYS: env.credentialSigningKeys ?? '[]',
    AWS_KMS_REGION: env.awsKmsRegion,
  })

  // Pools criados durante o boot. O lifecycle fecha todos depois que os loops
  // param; `Set` evita fechar o mesmo pool duas vezes (admin e retenção podem
  // compartilhar a mesma instância).
  const pools = new Set<DbPool>()

  const result = await runWorkerLifecycle({
    logger,
    close: () => closePools(pools, logger),
    start: (track) => {
      const ctx = buildWorkerContext(env)
      pools.add(ctx.pool)
      if (ctx.referencePool !== null) pools.add(ctx.referencePool)

      // A retenção precisa de privilégio de manutenção (DATABASE_ADMIN_URL):
      // remover `evidence` (sem DELETE para app_user) e varrer o grafo de
      // validações expiradas de todos os tenants (RLS é por tenant). Ver ADR
      // de retenção.
      const adminUrl = process.env.DATABASE_ADMIN_URL
      const adminRetentionPool = adminUrl !== undefined && adminUrl !== '' ? createDbPool(adminUrl) : null
      const retentionPool = adminRetentionPool ?? createDbPool(env.databaseUrl)
      pools.add(retentionPool)
      const retentionStore = makeObjectStore(env)
      track(startEvidenceRetentionLoop(retentionPool.db, retentionStore, logger))
      if (adminRetentionPool !== null) {
        track(startValidationRetentionLoop(adminRetentionPool.db, retentionStore, logger))
        track(startConsumptionReconciliationLoop(adminRetentionPool.db, logger))
        if (env.stripeSecretKey && env.stripeWebhookSecret) {
          initializeStripeProvider({
            secretKey: env.stripeSecretKey,
            webhookSecret: env.stripeWebhookSecret,
          })
          track(startBillingReconciliationLoop(adminRetentionPool.db, providerRegistry, logger))
        } else {
          logger.warn(
            { reason: 'BILLING_RECONCILIATION_STRIPE_CONFIG_MISSING' },
            'stripe reconciliation loop disabled: STRIPE_SECRET_KEY/STRIPE_WEBHOOK_SECRET not configured',
          )
        }
      } else {
        logger.warn(
          { reason: 'CONSUMPTION_RECONCILIATION_ADMIN_URL_MISSING' },
          'consumption financial reconciliation loop disabled: DATABASE_ADMIN_URL not configured',
        )
      }

      // A análise atravessa tenants (fila global) e por isso usa o pool de
      // manutenção. Sem `DATABASE_ADMIN_URL`, a RLS esconderia as linhas
      // `pending`: o worker avisa e não sobe o loop, em vez de falhar
      // silenciosamente.
      //
      // O analyzer usa a camada textual local (unpdf) como fonte preferencial
      // e o serviço Document Intelligence (Marker) quando a camada local não
      // entrega titular e endereço (complemento/OCR). Sem
      // `DOCUMENT_INTELLIGENCE_URL`, o cliente fica desabilitado e o analyzer
      // opera exatamente como antes (nenhuma chamada externa).
      const documentIntelligence = makeDocumentIntelligenceClient({
        url: env.documentIntelligenceUrl,
        timeoutMs: env.documentIntelligenceTimeoutMs ?? 360_000,
        maxFileSizeMb: env.documentIntelligenceMaxFileSizeMb ?? 30,
        logger,
      })
      const documentAnalyzer = makeDocumentAnalyzer({
        documentIntelligence: documentIntelligence.enabled ? documentIntelligence : null,
      })
      if (documentIntelligence.enabled) {
        logger.info(
          { url: env.documentIntelligenceUrl, timeoutMs: env.documentIntelligenceTimeoutMs },
          'document intelligence (marker) enabled for evidence analysis',
        )
      } else {
        logger.info(
          { reason: 'DOCUMENT_INTELLIGENCE_URL_MISSING' },
          'document intelligence disabled: analyzer uses local text layer only',
        )
      }
      const s3Configured = hasStorageConfig(env)
      if (adminRetentionPool !== null && s3Configured) {
        track(
          startEvidenceAnalysisLoop(
            adminRetentionPool.db,
            retentionStore,
            documentAnalyzer,
            env.evidenceAnalysisMaxBytes,
            logger,
          ),
        )
      } else {
        if (adminRetentionPool === null) {
          logger.warn(
            { reason: 'EVIDENCE_ANALYSIS_ADMIN_URL_MISSING' },
            'evidence analysis loop disabled: DATABASE_ADMIN_URL not configured',
          )
        }
        if (!s3Configured) {
          logger.warn(
            { reason: 'EVIDENCE_ANALYSIS_S3_MISSING' },
            'evidence analysis loop disabled: S3 settings not configured',
          )
        }
      }

      // A verificação só depende do banco: lê a análise terminal e materializa
      // a observação. Se não houver pool de manutenção, a RLS esconderia as
      // linhas de outros tenants, então o loop não sobe.
      if (adminRetentionPool !== null) {
        track(startEvidenceVerificationLoop(adminRetentionPool.db, logger, ctx.referencePool?.db))
      } else {
        logger.warn(
          { reason: 'EVIDENCE_VERIFICATION_ADMIN_URL_MISSING' },
          'evidence verification loop disabled: DATABASE_ADMIN_URL not configured',
        )
      }

      // Vertical slice F3: consulta fiscal pela referência extraída do
      // comprovante (adapter NF3e/SVRS já existente) + reavaliação
      // determinística do claim. O scan usa o pool de manutenção; a
      // reavaliação usa o pool do app (RLS).
      const deepDeps: DeepEnrichDeps = {
        db: ctx.pool.db,
        t1Checkers: ctx.t1Checkers,
        t2Checkers: ctx.t2Checkers,
        policy: ctx.policy,
        policyHash: ctx.policyHash,
        clock: systemClock,
        signalCache: ctx.signalCache,
        credentialIssuer: {
          issuerOrigin: env.credentialIssuerOrigin ?? 'https://comprova.local',
          signingKeyProvider,
          credentialTtlSeconds: ctx.policy.credential_ttl_seconds,
        },
        logger,
      }
      if (adminRetentionPool !== null) {
        track(
          startFiscalVerificationLoop(
            adminRetentionPool.db,
            makeNf3eFiscalAdapter(),
            (tenantId, validationId) => deepEnrich(deepDeps, { tenantId, validationId }),
            logger,
            ctx.referencePool?.db,
          ),
        )
      } else {
        logger.warn(
          { reason: 'FISCAL_VERIFICATION_ADMIN_URL_MISSING' },
          'fiscal verification loop disabled: DATABASE_ADMIN_URL not configured',
        )
      }

      // O loop de processamento de submissões do Holder consome o outbox e
      // processa os documentos de cada submissão concluída. Roda no pool de
      // manutenção porque atravessa tenants.
      if (adminRetentionPool !== null) {
        track(startHolderSubmissionProcessingLoop(adminRetentionPool.db, retentionStore, logger))
      } else {
        logger.warn(
          { reason: 'HOLDER_SUBMISSION_PROCESSING_ADMIN_URL_MISSING' },
          'holder submission processing loop disabled: DATABASE_ADMIN_URL not configured',
        )
      }

      // E-mails transacionais: consome a fila durável `email_delivery`. A
      // tabela não tem RLS (fila global), então o pool do app é suficiente.
      if (env.resendApiKey && env.emailFrom && env.emailPayloadEncryptionKey) {
        const emailService = new EmailService({
          db: ctx.pool.db,
          provider: new ResendEmailProvider({ apiKey: env.resendApiKey }),
          from: env.emailFrom,
          ...(env.emailReplyTo !== undefined ? { replyTo: env.emailReplyTo } : {}),
          payloadEncryptionKey: env.emailPayloadEncryptionKey,
          logger,
        })
        track(startLoop(() => emailTick(emailService, logger), env.emailPollIntervalMs, logger))
        logger.info(
          { event: 'email.processor_started', interval_ms: env.emailPollIntervalMs },
          'email delivery loop enabled',
        )
      } else {
        logger.warn(
          { reason: 'EMAIL_CONFIG_MISSING' },
          'email delivery loop disabled: RESEND_API_KEY, EMAIL_FROM and EMAIL_PAYLOAD_ENCRYPTION_KEY are required',
        )
      }

      logger.info({ retention: true }, 'worker listening')
    },
  })

  if (result === 'boot_failure') process.exitCode = 1
}

await main()
