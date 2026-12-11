/**
 * @comprova/billing-core — Core Billing Abstraction Layer
 *
 * Exporta interfaces, services e registry para o sistema de billing
 * com suporte a múltiplos providers (Stripe, Mercado Pago, Asaas, etc.).
 */

// Provider Interface & Registry
export * from './provider.js'
export * from './currency.js'
export { ProviderRegistry, providerRegistry } from './provider-registry.js'

// Erros e utilitários de domínio
export { BillingError, isBillingError, isUniqueViolation } from './errors.js'
export type { BillingErrorKind } from './errors.js'
export { slugify, normalizeSlug } from './slug.js'

// Domain Services
export {
  makeRechargeService,
  RechargeError,
  RECHARGE_MIN_MICROS,
  RECHARGE_MAX_MICROS,
} from './recharge.service.js'
export type { RechargeView, RechargeServiceDeps, RechargeStatus } from './recharge.service.js'
export { BillingPlanService, normalizePlanFeatures, normalizePlanPriceMicros } from './plan.service.js'
export {
  createBillingPeriod,
  getActiveBillingPeriod,
  getBillingPeriods,
  completeBillingPeriod,
  cancelBillingPeriod,
  getOrCreateBillingPeriod,
  BillingPeriodNotFoundError,
  NoBillingPeriodError,
} from './billing-period.service.js'
export type { BillingPeriodService } from './billing-period.service.js'
export {
  CatalogService,
  type CreateCatalogServiceInput,
  type UpdateCatalogServiceInput,
  type ListCatalogServicesFilter,
  type PlanServiceAssociationInput,
  type UpdatePlanServiceInput,
  type PlanServiceLink,
} from './catalog.service.js'
export { CustomerService } from './customer.service.js'
export { SubscriptionService } from './subscription.service.js'
export type { SubscriptionNotificationHooks } from './notification-hooks.js'
export { InvoiceService } from './invoice.service.js'
export {
  makeAssignmentService,
  PlanAssignmentError,
  PlanMismatchError,
  AssignmentLockedError,
} from './assignment.service.js'
export { makeOverageSettingsService, OverageSettingsError } from './overage-settings.service.js'
export type {
  OverageSettingsService,
  OverageSettingsInput,
  OverageSettingsOutput,
  OverageSettingsErrorCode,
  CommercialEligibility,
  OverageLimitType,
} from './overage-settings.service.js'
export { makeConsumptionService, ConsumptionServiceError } from './consumption.service.js'
export type {
  ConsumptionService,
  ConsumptionReservationOutput,
  ConsumptionCalculationOutput,
  ConsumptionServiceErrorCode,
  ConsumptionBucket,
  ConsumptionReservationStatus,
  ConsumptionFinancialStatus,
  ConsumptionFinancialOutput,
  ConsumptionReconciliationOutput,
  ReserveConsumptionInput,
  ConfirmConsumptionInput,
  ReleaseConsumptionInput,
} from './consumption.service.js'
export type {
  AssignmentService,
  AssignmentServiceDeps,
  ActivePlanAssignment,
  AssignmentAdmin,
  AssignmentBlock,
  AssignPlanInput,
  ReplaceAssignmentInput,
  CancelAssignmentInput,
  PlanAssignmentErrorCode,
} from './assignment.service.js'

// Types re-exportados para conveniência
export type { PlanFeatures, PlanPricing } from './provider.js'
export type { CreatePlanInput, UpdatePlanInput, PlanDetail } from './plan.service.js'
export type { BillingContact } from './provider.js'
export type { ActivateBillingInput, SubscriptionWithPlan } from './subscription.service.js'
export type { InvoiceWithDetails } from './invoice.service.js'
