import { createLogger, createMetrics } from '@comprova/observability'
import { createDbPool } from '@comprova/db'
import Redis from 'ioredis'
import { buildApp, buildFastPathDeps } from './app.js'
import { loadConfig } from './config.js'
import { startBatchLoop } from './services/batch-processor.js'
import { startPublisherLoop } from './modules/webhooks/outbox-publisher.js'
import { initializeStripeProvider } from '@comprova/billing-stripe'
import { providerRegistry } from '@comprova/billing-core'

const config = loadConfig()

// Inicializa provider de billing (Stripe) se credenciais estiverem presentes.
// Falha fechado no boot se houver erro de configuração do Stripe.
if (config.STRIPE_SECRET_KEY && config.STRIPE_WEBHOOK_SECRET) {
  initializeStripeProvider({
    secretKey: config.STRIPE_SECRET_KEY,
    webhookSecret: config.STRIPE_WEBHOOK_SECRET,
  })
}

const logger = createLogger({ level: config.LOG_LEVEL, base: { service: 'api' }, file: config.LOG_FILE })
const pool = createDbPool(config.DATABASE_URL)
const adminPool = config.DATABASE_ADMIN_URL !== undefined ? createDbPool(config.DATABASE_ADMIN_URL) : null
if (adminPool === null) {
  logger.warn(
    'DATABASE_ADMIN_URL not configured: admin organization routes will return 503 and batch loop is disabled',
  )
}
const refPool =
  config.REFERENCE_DATABASE_URL !== undefined ? createDbPool(config.REFERENCE_DATABASE_URL) : null
const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1, lazyConnect: true })
const metrics = createMetrics()

const app = await buildApp({
  config,
  db: pool.db,
  ...(adminPool !== null ? { adminDb: adminPool.db } : {}),
  ...(refPool !== null ? { referenceDb: refPool.db } : {}),
  redis,
  logger,
  metrics,
  providerRegistry,
})

const stopPublisher = config.WORKER_LOOPS
  ? startPublisherLoop({ db: pool.db, pepper: config.API_KEY_PEPPER, logger }, 2_000)
  : null
const stopBatch =
  adminPool !== null
    ? startBatchLoop(
        {
          adminDb: adminPool.db,
          fastPath: buildFastPathDeps(pool.db, config, undefined, refPool?.db),
        },
        1_000,
      )
    : null

const shutdown = async (signal: string): Promise<void> => {
  logger.info({ signal }, 'graceful shutdown started')
  stopPublisher?.()
  stopBatch?.()
  let hadError = false
  try {
    await app.close()
    await pool.end()
    if (adminPool !== null) await adminPool.end()
    if (refPool !== null) await refPool.end()
    redis.disconnect()
  } catch (err) {
    hadError = true
    logger.error({ err: err instanceof Error ? err.message : String(err) }, 'error during shutdown')
  }
  process.exit(hadError ? 1 : 0)
}

process.once('SIGTERM', () => shutdown('SIGTERM'))
process.once('SIGINT', () => shutdown('SIGINT'))
process.on('uncaughtException', (err) => {
  logger.error({ err: err.message }, 'uncaught exception')
  shutdown('uncaughtException')
})

await redis.connect()
await app.listen({ port: config.PORT, host: config.HOST })
logger.info(
  {
    port: config.PORT,
    host: config.HOST,
    worker_loops: config.WORKER_LOOPS,
  },
  'api listening',
)
