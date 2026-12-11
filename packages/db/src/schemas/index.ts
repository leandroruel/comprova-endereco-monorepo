import { addressProfile, canonicalAddress } from './addresses.js'
import {
  verifierAuthAccount,
  verifierAuthSession,
  verifierAuthUser,
  verifierAuthVerification,
} from './auth.js'
import { batch, batchItem } from './batches.js'
import { addressSignalCache, claim, claimEvidence, signal } from './claims.js'
import { evidence } from './evidence.js'
import { evidenceArtifact } from './evidence-artifact.js'
import { evidenceArtifactClaimEvidence } from './evidence-artifact-claim-evidence.js'
import { evidenceAnalysis } from './evidence-analysis.js'
import { evidenceVerificationAttempt } from './evidence-verification.js'
import { outbox, webhookDelivery, webhookEndpoint } from './events.js'
import { credentialIssuance, credentialStatus, issuerSigningKey } from './issuers.js'
import {
  legalBasis,
  refCnaeDivisaoCategoria,
  refEstabelecimentoHistory,
  refReceitaEmpresa,
  refReceitaEstabelecimento,
  refReceitaMunicipio,
  refReceitaSimples,
  refReceitaSocio,
} from './reference-receita.js'
import { refCep, refCnefeAddress, refKnownSharedAddress } from './reference-address.js'
import { subject } from './subjects.js'
import { apiKey, tenant } from './tenancy.js'
import { organizationInvitation, organizationMember } from './organizations.js'
import { auditLog, tenantQuotaAudit, usageBillingUnit, usageEvent, usageEventIdempotency } from './usage.js'
import {
  billingPlan,
  tenantSubscription,
  invoice,
  payment,
  providerWebhookEvent,
  tenantBillingPeriod,
  tenantBillingSettings,
  tenantConsumptionReservation,
  tenantConsumptionFinancialOp,
  walletRecharge,
} from './billing.js'
export {
  billingPlan,
  tenantSubscription,
  invoice,
  payment,
  providerWebhookEvent,
  tenantBillingPeriod,
  tenantBillingSettings,
  tenantConsumptionReservation,
  tenantConsumptionFinancialOp,
  walletRecharge,
}
import { billingPlanService, catalogService } from './catalog.js'
export { billingPlanService, catalogService }
import { tenantPlanAssignment, tenantBillingOperation } from './assignment.js'
export { tenantPlanAssignment, tenantBillingOperation, assignmentStatus } from './assignment.js'
export { normalizeCommercialSnapshot } from './assignment.js'
export type {
  TenantPlanAssignment,
  NewTenantPlanAssignment,
  AssignmentSource,
  AssignmentProviderSyncStatus,
  AssignmentEndReason,
  AssignmentStatus,
  CommercialPlanSnapshot,
  CommercialPlanSnapshotV1,
  TenantBillingOperation,
  NewTenantBillingOperation,
  BillingOperationStatus,
  BillingFailureClass,
} from './assignment.js'
export type {
  CatalogService,
  NewCatalogService,
  CatalogServiceStatus,
  BillingPlanService,
  NewBillingPlanService,
} from './catalog.js'
export type {
  BillingPlan,
  NewBillingPlan,
  TenantSubscription,
  NewTenantSubscription,
  TenantBillingPeriod,
  NewTenantBillingPeriod,
  TenantBillingSettings,
  NewTenantBillingSettings,
  TenantConsumptionReservation,
  NewTenantConsumptionReservation,
  TenantConsumptionFinancialOp,
  NewTenantConsumptionFinancialOp,
  WalletRecharge,
  NewWalletRecharge,
  Invoice,
  NewInvoice,
  Payment,
  NewPayment,
} from './billing.js'
import { validation, validationIdempotency } from './validations.js'
import { validationCustomerDocument } from './validation-customer-document.js'
import { holder } from './holder.js'
import { holderInformationRequest } from './holder-information-request.js'
import { holderInformationRequestEvent } from './holder-information-request-event.js'
import { holderAccessToken } from './holder-access-token.js'
import { holderItemResponse } from './holder-item-response.js'
import { holderInformationRequestDocument } from './holder-information-request-document.js'
import { holderSubmissionProcessing } from './holder-submission-processing.js'
import { holderConsent } from './holder-consent.js'
import { kycProcess, kycEvent } from './kyc.js'
import { emailDelivery, emailProviderEvent } from './notifications.js'
export * from './notifications.js'
export * from './enums.js'
export * from './holder-submission-processing.js'
export * from './tenancy.js'
export * from './organizations.js'
export * from './issuers.js'
export * from './reference-receita.js'
export * from './reference-address.js'
export * from './auth.js'
export * from './addresses.js'
export * from './subjects.js'
export * from './validations.js'
export * from './validation-customer-document.js'
export * from './claims.js'
export * from './evidence.js'
export * from './evidence-artifact.js'
export * from './evidence-artifact-claim-evidence.js'
export * from './evidence-analysis.js'
export * from './evidence-verification.js'
export * from './events.js'
export * from './usage.js'
export * from './batches.js'
export * from './holder.js'
export * from './holder-information-request.js'
export * from './holder-information-request-event.js'
export * from './holder-access-token.js'
export * from './holder-item-response.js'
export * from './holder-information-request-document.js'
export * from './holder-consent.js'
export * from './kyc.js'

/**
 * Mapa canônico de tabelas para o Drizzle (`drizzle(client, { schema })`) e
 * para quem precisa iterar o modelo. É explícito de propósito: um registro
 * novo entra aqui de forma revisável, sem espalhar objetos de módulo que não
 * são tabelas.
 */
export const schema = {
  tenant,
  apiKey,
  organizationMember,
  organizationInvitation,
  issuerSigningKey,
  credentialStatus,
  credentialIssuance,
  legalBasis,
  refReceitaEstabelecimento,
  refReceitaEmpresa,
  refReceitaSocio,
  refReceitaSimples,
  refReceitaMunicipio,
  refCnaeDivisaoCategoria,
  refEstabelecimentoHistory,
  refCnefeAddress,
  refCep,
  refKnownSharedAddress,
  verifierAuthUser,
  verifierAuthSession,
  verifierAuthAccount,
  verifierAuthVerification,
  canonicalAddress,
  addressProfile,
  subject,
  validation,
  validationIdempotency,
  validationCustomerDocument,
  claim,
  claimEvidence,
  signal,
  addressSignalCache,
  evidence,
  evidenceArtifact,
  evidenceArtifactClaimEvidence,
  evidenceAnalysis,
  evidenceVerificationAttempt,
  outbox,
  webhookEndpoint,
  webhookDelivery,
  usageEvent,
  usageEventIdempotency,
  usageBillingUnit,
  tenantQuotaAudit,
  auditLog,
  holder,
  holderInformationRequest,
  holderInformationRequestEvent,
  holderAccessToken,
  holderItemResponse,
  holderInformationRequestDocument,
  holderSubmissionProcessing,
  holderConsent,
  kycProcess,
  kycEvent,
  batch,
  batchItem,
  // Billing (migration 0094)
  billingPlan,
  tenantSubscription,
  invoice,
  payment,
  providerWebhookEvent,
  tenantBillingPeriod,
  // Configurações de uso excedente por tenant (migration 0108)
  tenantBillingSettings,
  // Reserva durável de consumo por tenant (migration 0109)
  tenantConsumptionReservation,
  // Operação financeira da reserva de excedente (migration 0111)
  tenantConsumptionFinancialOp,
  // Recarga pré-paga da wallet (migration 0116)
  walletRecharge,
  // Catálogo comercial (migration 0097)
  catalogService,
  billingPlanService,
  // Atribuição de plano e operações de contratação (migrations 0098/0099)
  tenantPlanAssignment,
  tenantBillingOperation,
  // Notificações transacionais (migration 0104)
  emailDelivery,
  emailProviderEvent,
} as const
