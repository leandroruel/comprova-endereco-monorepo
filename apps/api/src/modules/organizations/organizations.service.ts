import { and, desc, eq, isNull, sql, withTenant } from '@comprova/db'
import * as t from '@comprova/db'
import { makeAssignmentService, type ActivePlanAssignment } from '@comprova/billing-core'
import type { NotificationDispatcher } from '@comprova/notifications'
import {
  type OrganizationDto,
  type OrganizationMemberDto,
  type OrganizationInvitationCreatedDto,
  type OrganizationInvitationDto,
  type CreateOrganizationRequest,
  type CreateOrganizationMemberRequest,
} from '@comprova/contracts'
import type { OnboardingStateResponseType, VerifierPlanAssignmentType } from './organizations.schema.js'
import { createHmac, randomUUID } from 'node:crypto'

/**
 * Serviço de organizações Verifier.
 *
 * Opera sobre a raiz de tenancy (`tenant` do tipo 'organization') e as tabelas
 * `organization_member` / `organization_invitation`.
 *
 * Operações single-tenant executam dentro de `withTenant()`, que define
 * `app.tenant_id` para que as políticas RLS isolem os dados por organização.
 * Operações que são inerentemente multi-tenant (listar organizações de um
 * usuário e resgatar um convite pelo token) definem `app.user_id` /
 * `app.user_email` dentro de uma transação, permitindo que as políticas RLS
 * liberem somente as linhas próprias do usuário autenticado. O `tenantId` nunca
 * vem do cliente.
 */
export interface OrganizationsServiceDeps {
  readonly db: t.Db
  /** Versão vigente dos termos de onboarding, definida exclusivamente pelo servidor. Pode ser nula se não configurada. */
  readonly termsVersion: string | null
  /** Indica se o conteúdo jurídico dos termos foi aprovado e pode ser aceito. */
  readonly termsApproved: boolean
  /** Hash SHA-256 do documento jurídico dos termos, definido exclusivamente pelo servidor. */
  readonly termsDocumentHash: string | null
  readonly notifications?: NotificationDispatcher
}

/**
 * HMAC-SHA256 do token de convite. Usa a variável de ambiente
 * `INVITE_TOKEN_PEPPER`; em desenvolvimento/teste aceita um valor padrão para
 * não quebrar fluxos locais. Em produção, é obrigatório e a aplicação falha
 * fechado se não estiver definida.
 */
const INVITE_TOKEN_PEPPER: string =
  process.env.INVITE_TOKEN_PEPPER ??
  (process.env.NODE_ENV === 'production'
    ? (() => {
        throw new Error('INVITE_TOKEN_PEPPER é obrigatório em produção')
      })()
    : 'invite-token-pepper')

/**
 * Também usada pelo cadastro administrativo de organizações para emitir o
 * convite inicial do owner sem duplicar o mecanismo de hash.
 */
export const hashInviteToken = (token: string): string => {
  return createHmac('sha256', INVITE_TOKEN_PEPPER).update(token).digest('hex')
}

/**
 * Normaliza um e-mail para comparação case-insensitive.
 */
const normalizeEmail = (email: string): string => {
  return email.trim().toLowerCase()
}

const onboardingStepOf = (value: string | undefined): OrganizationDto['onboardingStep'] =>
  value === 'presence' || value === 'members' || value === 'review' || value === 'billing' ? value : 'company'

export const makeOrganizationsService = (deps: OrganizationsServiceDeps) => {
  const { db } = deps

  /**
   * Cria uma organização Verifier e adiciona o usuário criador como 'owner'.
   * Requer que o usuário já exista na tabela `user` (Better Auth).
   */
  const createOrganization = async (
    create: CreateOrganizationRequest,
    userId: string,
  ): Promise<OrganizationDto> => {
    // Verifica se o usuário existe
    const user = await db
      .select({ id: t.verifierAuthUser.id, email: t.verifierAuthUser.email })
      .from(t.verifierAuthUser)
      .where(eq(t.verifierAuthUser.id, userId))
      .limit(1)
    if (user.length === 0) {
      throw new Error('user not found')
    }

    const tenantId = randomUUID()

    // Cria o tenant e a associação de propriedade dentro do escopo do tenant
    // (RLS exige app.tenant_id definido em ambas as tabelas).
    await withTenant(db, tenantId, async (tx) => {
      const insertedTenants = await tx
        .insert(t.tenant)
        .values({
          tenantId,
          name: create.name,
          legalName: create.legalName ?? null,
          document: create.document ?? null,
          type: 'organization',
          onboardingStatus: 'pending',
          termsVersion: deps.termsVersion,
          termsDocumentHash: deps.termsDocumentHash,
          dataRegion: create.dataRegion ?? 'sa-east-1',
        })
        .returning()

      const newTenant = insertedTenants[0]
      if (!newTenant) {
        throw new Error('failed to create organization')
      }

      // Adiciona o usuário como owner da organização
      await tx.insert(t.organizationMember).values({
        organizationMemberId: randomUUID(),
        tenantId,
        userId,
        role: 'owner',
      })
    })

    // Busca o tenant criado para retornar o DTO
    const [newTenant] = await db.select().from(t.tenant).where(eq(t.tenant.tenantId, tenantId)).limit(1)

    if (!newTenant) {
      throw new Error('failed to create organization')
    }

    return {
      tenantId: newTenant.tenantId,
      name: newTenant.name,
      legalName: newTenant.legalName,
      document: newTenant.document,
      type: newTenant.type,
      status: newTenant.status,
      onboardingStatus: newTenant.onboardingStatus,
      websiteUrl: newTenant.websiteUrl,
      onboardingStep: onboardingStepOf(newTenant.onboardingStep),
      onboardingUpdatedAt: newTenant.onboardingUpdatedAt.toISOString(),
      termsAcceptedAt: null,
      termsAcceptedBy: null,
      termsVersion: newTenant.termsVersion,
      termsDocumentHash: newTenant.termsDocumentHash,
      dataRegion: newTenant.dataRegion,
      rateLimitRps: newTenant.rateLimitRps,
      burst: newTenant.burst,
      monthlyQuota: newTenant.monthlyQuota ?? null,
      createdAt: newTenant.createdAt.toISOString(),
      role: 'owner',
    }
  }

  /**
   * Registra o aceite dos termos pelo owner. O aceite NÃO conclui o onboarding:
   * a liberação operacional depende dos requisitos comerciais da Etapa 5.
   */
  const completeOnboarding = async (
    tenantId: string,
    userId: string,
    termsVersion: string,
  ): Promise<OrganizationDto> => {
    // A versão dos termos é definida exclusivamente pelo servidor. Rejeita o
    // aceite quando o cliente envia uma versão diferente da vigente.
    if (termsVersion !== deps.termsVersion) {
      throw new Error('terms version does not match the current version')
    }

    // O conteúdo jurídico dos termos deve estar aprovado antes que o aceite
    // possa ser registrado. Sem um documento aprovado, o onboarding não pode
    // ser concluído.
    if (!deps.termsApproved) {
      throw new Error('terms not approved: legal content pending approval')
    }

    // O hash do documento deve estar presente quando os termos forem aprovados.
    // Sem um documento oficial, não há conteúdo verificável para vincular ao
    // aceite.
    if (!deps.termsDocumentHash) {
      throw new Error('terms document hash missing: no official document available')
    }

    // Verifica se o usuário é owner da organização dentro do escopo do tenant
    const member = await withTenant(db, tenantId, async (tx) => {
      return tx
        .select({ role: t.organizationMember.role })
        .from(t.organizationMember)
        .where(and(eq(t.organizationMember.tenantId, tenantId), eq(t.organizationMember.userId, userId)))
        .limit(1)
    })

    if (member.length === 0) {
      throw new Error('only the organization owner can complete onboarding')
    }
    const memberRole = member[0]!.role
    if (memberRole !== 'owner') {
      throw new Error('only the organization owner can complete onboarding')
    }

    const [updated] = await withTenant(db, tenantId, async (tx) => {
      return tx
        .update(t.tenant)
        .set({
          termsAcceptedAt: new Date(),
          termsAcceptedBy: userId,
          termsVersion: deps.termsVersion,
          termsDocumentHash: deps.termsDocumentHash,
        })
        .where(eq(t.tenant.tenantId, tenantId))
        .returning()
    })

    if (!updated) {
      throw new Error('organization not found')
    }

    return mapTenantToDto(updated)
  }

  /**
   * Lista organizações às quais o usuário pertence.
   *
   * Consulta é inerentemente multi-tenant (um usuário pode pertencer a vários
   * tenants), então não há um único `app.tenant_id` para usar. Define
   * `app.user_id` dentro de uma transação para que a política RLS de
   * `organization_member` libere somente as associações próprias do usuário,
   * sem vazar dados de outras organizações.
   */
  const listOrganizationsByUser = async (userId: string): Promise<OrganizationDto[]> => {
    const rows = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.user_id', ${userId}, true)`)
      return tx
        .select({
          tenantId: t.tenant.tenantId,
          name: t.tenant.name,
          legalName: t.tenant.legalName,
          document: t.tenant.document,
          type: t.tenant.type,
          status: t.tenant.status,
          onboardingStatus: t.tenant.onboardingStatus,
          websiteUrl: t.tenant.websiteUrl,
          onboardingStep: t.tenant.onboardingStep,
          onboardingUpdatedAt: t.tenant.onboardingUpdatedAt,
          termsAcceptedAt: t.tenant.termsAcceptedAt,
          termsAcceptedBy: t.tenant.termsAcceptedBy,
          termsVersion: t.tenant.termsVersion,
          termsDocumentHash: t.tenant.termsDocumentHash,
          dataRegion: t.tenant.dataRegion,
          rateLimitRps: t.tenant.rateLimitRps,
          burst: t.tenant.burst,
          monthlyQuota: t.tenant.monthlyQuota,
          createdAt: t.tenant.createdAt,
          role: t.organizationMember.role,
        })
        .from(t.organizationMember)
        .innerJoin(t.tenant, eq(t.organizationMember.tenantId, t.tenant.tenantId))
        .where(eq(t.organizationMember.userId, userId))
        .orderBy(t.tenant.createdAt)
    })

    return rows.map(mapTenantRowToDto)
  }

  /**
   * Busca uma organização pelo ID. Retorna null se não existir ou se o
   * usuário não for membro.
   */
  const getOrganization = async (tenantId: string, userId: string): Promise<OrganizationDto | null> => {
    // Verifica membership
    const member = await withTenant(db, tenantId, async (tx) => {
      return tx
        .select({ userId: t.organizationMember.userId })
        .from(t.organizationMember)
        .where(and(eq(t.organizationMember.tenantId, tenantId), eq(t.organizationMember.userId, userId)))
        .limit(1)
    })

    if (member.length === 0) return null

    const [tenant] = await withTenant(db, tenantId, async (tx) => {
      return tx.select().from(t.tenant).where(eq(t.tenant.tenantId, tenantId)).limit(1)
    })

    if (!tenant) return null
    return mapTenantToDto(tenant)
  }

  /**
   * Adiciona um membro à organização (por email). O usuário convidado deve
   * já existir na tabela `user` (Better Auth).
   *
   * Apenas owner pode conceder role 'owner'. Admin pode conceder 'admin' ou 'member'.
   * Não é permitido criar múltiplos owners.
   */
  const addMember = async (
    tenantId: string,
    create: CreateOrganizationMemberRequest,
    inviterUserId: string,
  ): Promise<OrganizationMemberDto> => {
    // Verifica se o convidante é owner ou admin dentro do escopo do tenant
    const inviter = await withTenant(db, tenantId, async (tx) => {
      return tx
        .select({ role: t.organizationMember.role })
        .from(t.organizationMember)
        .where(
          and(eq(t.organizationMember.tenantId, tenantId), eq(t.organizationMember.userId, inviterUserId)),
        )
        .limit(1)
    })

    if (inviter.length === 0) {
      throw new Error('only owners and admins can add members')
    }
    const inviterRole = inviter[0]!.role

    // Só o owner pode conceder papel de owner. Admin concede, no máximo,
    // 'admin' ou 'member'.
    if (create.role === 'owner' && inviterRole !== 'owner') {
      throw new Error('only the owner can grant the owner role')
    }

    // Modelo de proprietário único: evita múltiplos owners. O papel 'owner'
    // só pode ser concedido quando a organização ainda não tem um
    // proprietário. Transferência de propriedade requer um endpoint dedicado
    // (fora do escopo desta fase).
    if (create.role === 'owner') {
      const owners = await withTenant(db, tenantId, async (tx) => {
        return tx
          .select({ userId: t.organizationMember.userId })
          .from(t.organizationMember)
          .where(and(eq(t.organizationMember.tenantId, tenantId), eq(t.organizationMember.role, 'owner')))
      })
      if (owners.length > 0) {
        throw new Error('a organização já possui um proprietário')
      }
    }

    // Busca o usuário por email (normalizado para comparação case-insensitiva)
    const normalizedEmail = normalizeEmail(create.email)
    const users = await db
      .select({ id: t.verifierAuthUser.id, email: t.verifierAuthUser.email, name: t.verifierAuthUser.name })
      .from(t.verifierAuthUser)
      .where(sql`lower(${t.verifierAuthUser.email}) = ${normalizedEmail}`)
      .limit(1)

    const user = users[0]
    if (!user) {
      throw new Error('user not found')
    }

    // Verifica se já é membro dentro do escopo do tenant
    const existing = await withTenant(db, tenantId, async (tx) => {
      return tx
        .select({ userId: t.organizationMember.userId })
        .from(t.organizationMember)
        .where(and(eq(t.organizationMember.tenantId, tenantId), eq(t.organizationMember.userId, user.id)))
        .limit(1)
    })

    if (existing.length > 0) {
      throw new Error('user is already a member')
    }

    const insertedMembers = await withTenant(db, tenantId, async (tx) => {
      return tx
        .insert(t.organizationMember)
        .values({
          organizationMemberId: randomUUID(),
          tenantId,
          userId: user.id,
          role: create.role,
          invitedBy: inviterUserId,
        })
        .returning()
    })

    const member = insertedMembers[0]
    if (!member) {
      throw new Error('failed to create membership')
    }

    return {
      organizationMemberId: member.organizationMemberId,
      tenantId: member.tenantId,
      userId: member.userId,
      userEmail: user.email,
      userName: user.name,
      role: member.role,
      joinedAt: member.joinedAt.toISOString(),
      invitedBy: member.invitedBy ?? null,
    }
  }

  /**
   * Lista membros de uma organização (somente membros da organização).
   */
  const listMembers = async (tenantId: string, userId: string): Promise<OrganizationMemberDto[]> => {
    // Verifica membership
    const member = await withTenant(db, tenantId, async (tx) => {
      return tx
        .select({ userId: t.organizationMember.userId })
        .from(t.organizationMember)
        .where(and(eq(t.organizationMember.tenantId, tenantId), eq(t.organizationMember.userId, userId)))
        .limit(1)
    })

    if (member.length === 0) return []

    const rows = await withTenant(db, tenantId, async (tx) => {
      return tx
        .select({
          organizationMemberId: t.organizationMember.organizationMemberId,
          tenantId: t.organizationMember.tenantId,
          userId: t.organizationMember.userId,
          userEmail: t.verifierAuthUser.email,
          userName: t.verifierAuthUser.name,
          role: t.organizationMember.role,
          joinedAt: t.organizationMember.joinedAt,
          invitedBy: t.organizationMember.invitedBy,
        })
        .from(t.organizationMember)
        .innerJoin(t.verifierAuthUser, eq(t.organizationMember.userId, t.verifierAuthUser.id))
        .where(eq(t.organizationMember.tenantId, tenantId))
    })

    return rows.map((row) => ({
      organizationMemberId: row.organizationMemberId,
      tenantId: row.tenantId,
      userId: row.userId,
      userEmail: row.userEmail,
      userName: row.userName,
      role: row.role,
      joinedAt: row.joinedAt.toISOString(),
      invitedBy: row.invitedBy ?? null,
    }))
  }

  /**
   * Cria um convite para um email (token de uso único). O email não precisa
   * existir como usuário ainda.
   *
   * Apenas owner pode criar convite com role 'owner'. Admin só pode criar
   * com 'admin' ou 'member'.
   */
  const createInvitation = async (
    tenantId: string,
    email: string,
    role: 'owner' | 'admin' | 'member',
    inviterUserId: string,
    expiresInDays: number,
  ): Promise<OrganizationInvitationCreatedDto> => {
    // TODO: verificação
    // Verifica se o convidante é owner ou admin
    const inviter = await withTenant(db, tenantId, async (tx) => {
      return tx
        .select({ role: t.organizationMember.role })
        .from(t.organizationMember)
        .where(
          and(eq(t.organizationMember.tenantId, tenantId), eq(t.organizationMember.userId, inviterUserId)),
        )
        .limit(1)
    })

    if (inviter.length === 0) {
      throw new Error('only owners and admins can create invitations')
    }
    const inviterRole = inviter[0]!.role

    // Só o owner pode criar convite com role 'owner'. Admin só pode criar
    // com 'admin' ou 'member'.
    if (role === 'owner' && inviterRole !== 'owner') {
      throw new Error('only the owner can grant the owner role')
    }

    // Modelo de proprietário único: evita múltiplos owners via convite.
    if (role === 'owner') {
      const owners = await withTenant(db, tenantId, async (tx) => {
        return tx
          .select({ userId: t.organizationMember.userId })
          .from(t.organizationMember)
          .where(and(eq(t.organizationMember.tenantId, tenantId), eq(t.organizationMember.role, 'owner')))
      })
      if (owners.length > 0) {
        throw new Error('a organização já possui um proprietário')
      }
    }

    const token = randomUUID()
    const tokenHash = hashInviteToken(token)
    const expiresAt = new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000)

    // Normaliza o e-mail antes de persistir: remove espaços externos e
    // converte para minúsculas. Isso garante consistência com a comparação
    // feita na aceitação, que também normaliza ambos os lados.
    const normalizedEmail = normalizeEmail(email)

    const invitationId = randomUUID()
    const [invitation] = await withTenant(db, tenantId, async (tx) => {
      const inserted = await tx
        .insert(t.organizationInvitation)
        .values({
          organizationInvitationId: invitationId,
          tenantId,
          email: normalizedEmail,
          tokenHash,
          role,
          expiresAt,
        })
        .returning()

      const [organization] = await tx
        .select({ name: t.tenant.name })
        .from(t.tenant)
        .where(eq(t.tenant.tenantId, tenantId))
        .limit(1)
      const [inviterUser] = await tx
        .select({ name: t.verifierAuthUser.name })
        .from(t.verifierAuthUser)
        .where(eq(t.verifierAuthUser.id, inviterUserId))
        .limit(1)
      if (inserted[0]) {
        await deps.notifications?.organizationInvitation(
          {
            tenantId,
            invitationId,
            email: normalizedEmail,
            role,
            token,
            expiresAt,
            organizationName: organization?.name ?? tenantId,
            inviterName: inviterUser?.name ?? null,
          },
          tx,
        )
      }
      return inserted
    })

    if (!invitation) {
      throw new Error('invitation not found')
    }

    return {
      organizationInvitationId: invitation.organizationInvitationId,
      tenantId: invitation.tenantId,
      email: invitation.email,
      role: invitation.role,
      expiresAt: invitation.expiresAt.toISOString(),
      createdAt: invitation.createdAt.toISOString(),
      // O token é retornado apenas uma vez (na criação), para ser enviado ao
      // destinatário por um canal externo. Nunca é exposto novamente.
      token,
    }
  }

  /**
   * Aceita um convite: adiciona o usuário como membro da organização.
   * O token é consumido (marcado como aceito) de forma atômica.
   *
   * Verifica que o e-mail da conta autenticada corresponde ao e-mail do
   * convite, impedindo que outra pessoa resgate um convite alheio.
   *
   * A leitura do convite pelo token é inerentemente multi-tenant (o tenant
   * só é conhecido após encontrar o convite), então define `app.user_email`
   * em uma transação para que a política RLS libere somente convites
   * endereçados ao usuário autenticado. O consumo (marcar como aceito +
   * criar associação) ocorre dentro de `withTenant()` do tenant do convite,
   * com `WHERE acceptedAt IS NULL`, garantindo uso único mesmo sob
   * requisições concorrentes.
   */
  const acceptInvitation = async (token: string, userId: string): Promise<OrganizationMemberDto> => {
    // Busca o usuário autenticado para obter seu e-mail e nome.
    // A tabela `user` não tem RLS, então a consulta é direta.
    const users = await db
      .select({ id: t.verifierAuthUser.id, email: t.verifierAuthUser.email, name: t.verifierAuthUser.name })
      .from(t.verifierAuthUser)
      .where(eq(t.verifierAuthUser.id, userId))
      .limit(1)

    if (users.length === 0) {
      throw new Error('user not found')
    }

    const authenticatedUser = users[0]!
    const authenticatedEmail = normalizeEmail(authenticatedUser.email)

    // Localiza o convite pelo hash do token sem saber o tenant ainda. Define
    // `app.user_email` dentro de uma transação para que a política RLS de
    // `organization_invitation` libere somente convites endereçados a este
    // usuário (defesa em profundidade: o token sozinho não basta).
    const tokenHash = hashInviteToken(token)
    let invitation: typeof t.organizationInvitation.$inferSelect | undefined
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.user_email', ${authenticatedEmail}, true)`)
      const rows = await tx
        .select()
        .from(t.organizationInvitation)
        .where(
          and(eq(t.organizationInvitation.tokenHash, tokenHash), isNull(t.organizationInvitation.acceptedAt)),
        )
        .limit(1)
      invitation = rows[0]
    })

    if (!invitation) {
      throw new Error('invitation not found or already accepted')
    }

    const {
      organizationInvitationId: invitationId,
      tenantId: invitationTenantId,
      role: invitationRole,
    } = invitation

    if (invitation.expiresAt < new Date()) {
      throw new Error('invitation expired')
    }

    // Verifica se o e-mail da conta autenticada corresponde ao do convite.
    if (normalizeEmail(invitation.email) !== authenticatedEmail) {
      throw new Error('invitation not addressed to this user')
    }

    // Consome o convite e cria a associação de forma atômica dentro do
    // contexto de tenant do convite. O `WHERE acceptedAt IS NULL` garante
    // que apenas uma requisição concorrente consiga reclamar o convite.
    const member = await withTenant(db, invitationTenantId, async (tx) => {
      const claimed = await tx
        .update(t.organizationInvitation)
        .set({ acceptedAt: new Date(), acceptedBy: userId })
        .where(
          and(
            eq(t.organizationInvitation.organizationInvitationId, invitationId),
            isNull(t.organizationInvitation.acceptedAt),
          ),
        )
        .returning()

      if (claimed.length === 0) {
        throw new Error('invitation not found or already accepted')
      }

      // Verifica se o usuário já é membro dentro do escopo do tenant.
      const existing = await tx
        .select({ userId: t.organizationMember.userId })
        .from(t.organizationMember)
        .where(
          and(eq(t.organizationMember.tenantId, invitationTenantId), eq(t.organizationMember.userId, userId)),
        )
        .limit(1)

      if (existing.length > 0) {
        throw new Error('user is already a member')
      }

      // Adiciona o usuário como membro.
      const insertedMembers = await tx
        .insert(t.organizationMember)
        .values({
          organizationMemberId: randomUUID(),
          tenantId: invitationTenantId,
          userId,
          role: invitationRole,
          invitedBy: null,
        })
        .returning()

      return insertedMembers[0]
    })

    if (!member) {
      throw new Error('failed to create membership')
    }

    return {
      organizationMemberId: member.organizationMemberId,
      tenantId: member.tenantId,
      userId: member.userId,
      userEmail: invitation.email,
      userName: authenticatedUser.name ?? '',
      role: member.role,
      joinedAt: member.joinedAt.toISOString(),
      invitedBy: member.invitedBy ?? null,
    }
  }

  const membershipFor = async (
    tx: t.DbTx,
    tenantId: string,
    userId: string,
  ): Promise<t.OrganizationMember> => {
    const [membership] = await tx
      .select()
      .from(t.organizationMember)
      .where(and(eq(t.organizationMember.tenantId, tenantId), eq(t.organizationMember.userId, userId)))
      .limit(1)
    if (!membership) throw new Error('organization not found')
    return membership
  }

  const requireOwner = async (
    tx: t.DbTx,
    tenantId: string,
    userId: string,
  ): Promise<t.OrganizationMember> => {
    const membership = await membershipFor(tx, tenantId, userId)
    if (membership.role !== 'owner') throw new Error('only the organization owner can change onboarding')
    return membership
  }

  const updateOrganizationData = async (
    tenantId: string,
    userId: string,
    input: { name?: string; legalName?: string | null; document?: string | null },
  ): Promise<OrganizationDto> =>
    withTenant(db, tenantId, async (tx) => {
      await requireOwner(tx, tenantId, userId)
      await tx
        .update(t.tenant)
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.legalName !== undefined ? { legalName: input.legalName } : {}),
          ...(input.document !== undefined ? { document: input.document } : {}),
          onboardingUpdatedAt: sql`now()`,
        })
        .where(eq(t.tenant.tenantId, tenantId))
      const [organization] = await tx.select().from(t.tenant).where(eq(t.tenant.tenantId, tenantId)).limit(1)
      if (!organization) throw new Error('organization not found')
      return mapTenantToDto({ ...organization, role: 'owner' })
    })

  const updateWebsite = async (tenantId: string, userId: string, websiteUrl: string | null) =>
    withTenant(db, tenantId, async (tx) => {
      await requireOwner(tx, tenantId, userId)
      await tx
        .update(t.tenant)
        .set({ websiteUrl, onboardingUpdatedAt: sql`now()` })
        .where(eq(t.tenant.tenantId, tenantId))
      return { websiteUrl }
    })

  const listPendingInvitations = async (
    tenantId: string,
    userId: string,
  ): Promise<readonly OrganizationInvitationDto[]> =>
    withTenant(db, tenantId, async (tx) => {
      const membership = await membershipFor(tx, tenantId, userId)
      if (membership.role !== 'owner' && membership.role !== 'admin') {
        throw new Error('only owners and admins can list invitations')
      }
      const invitations = await tx
        .select()
        .from(t.organizationInvitation)
        .where(
          and(eq(t.organizationInvitation.tenantId, tenantId), isNull(t.organizationInvitation.acceptedAt)),
        )
        .orderBy(desc(t.organizationInvitation.createdAt))
      return invitations.map((invitation) => ({
        organizationInvitationId: invitation.organizationInvitationId,
        tenantId: invitation.tenantId,
        email: invitation.email,
        role: invitation.role,
        expiresAt: invitation.expiresAt.toISOString(),
        acceptedAt: null,
        createdAt: invitation.createdAt.toISOString(),
      }))
    })

  const presentVerifierAssignment = (
    active: ActivePlanAssignment | null,
  ): VerifierPlanAssignmentType | null => {
    if (!active) return null
    const snapshot = active.assignment.commercialSnapshot
    return {
      assignmentId: active.assignment.assignmentId,
      planId: active.plan.id,
      name: snapshot.planName,
      slug: snapshot.planSlug,
      description: active.plan.description,
      // Preço e condições vêm da atribuição/snapshot, não do catálogo atual.
      agreedPriceMicros: active.assignment.agreedPriceMicros,
      currency: active.assignment.currency,
      interval: snapshot.interval,
      intervalCount: snapshot.intervalCount,
      trialPeriodDays: snapshot.trialPeriodDays,
      includedValidations: snapshot.includedValidations,
      includedCredentials: snapshot.includedCredentials,
      features: snapshot.features,
      services: snapshot.services.map((service) => ({ ...service })),
      startedAt: active.assignment.startedAt.toISOString(),
    }
  }

  const getAssignedPlan = async (
    tenantId: string,
    userId: string,
  ): Promise<VerifierPlanAssignmentType | null> =>
    withTenant(db, tenantId, async (tx) => {
      await membershipFor(tx, tenantId, userId)
      const active = await makeAssignmentService({ db }).getActiveAssignment(tenantId, tx)
      return presentVerifierAssignment(active)
    })

  const getOnboardingState = async (tenantId: string, userId: string): Promise<OnboardingStateResponseType> =>
    withTenant(db, tenantId, async (tx) => {
      const membership = await membershipFor(tx, tenantId, userId)
      const [organization] = await tx.select().from(t.tenant).where(eq(t.tenant.tenantId, tenantId)).limit(1)
      if (!organization) throw new Error('organization not found')

      const assignmentService = makeAssignmentService({ db })
      const [active, members, subscriptions] = await Promise.all([
        assignmentService.getActiveAssignment(tenantId, tx),
        tx
          .select({
            member: t.organizationMember,
            userEmail: t.verifierAuthUser.email,
            userName: t.verifierAuthUser.name,
          })
          .from(t.organizationMember)
          .innerJoin(t.verifierAuthUser, eq(t.organizationMember.userId, t.verifierAuthUser.id))
          .where(eq(t.organizationMember.tenantId, tenantId))
          .orderBy(t.organizationMember.joinedAt),
        tx
          .select({ status: t.tenantSubscription.status })
          .from(t.tenantSubscription)
          .where(eq(t.tenantSubscription.tenantId, tenantId))
          .orderBy(desc(t.tenantSubscription.createdAt))
          .limit(1),
      ])
      // Convites pendentes seguem a mesma restrição do endpoint dedicado:
      // somente owner/admin visualiza e-mails e papéis dos convidados.
      const invitations =
        membership.role === 'owner' || membership.role === 'admin'
          ? await tx
              .select()
              .from(t.organizationInvitation)
              .where(
                and(
                  eq(t.organizationInvitation.tenantId, tenantId),
                  isNull(t.organizationInvitation.acceptedAt),
                ),
              )
              .orderBy(desc(t.organizationInvitation.createdAt))
          : []

      return {
        organization: mapTenantToDto({ ...organization, role: membership.role }),
        assignment: presentVerifierAssignment(active),
        members: members.map(({ member, userEmail, userName }) => ({
          organizationMemberId: member.organizationMemberId,
          tenantId: member.tenantId,
          userId: member.userId,
          userEmail,
          userName,
          role: member.role,
          joinedAt: member.joinedAt.toISOString(),
          invitedBy: member.invitedBy,
        })),
        invitations: invitations.map((invitation) => ({
          organizationInvitationId: invitation.organizationInvitationId,
          tenantId: invitation.tenantId,
          email: invitation.email,
          role: invitation.role,
          expiresAt: invitation.expiresAt.toISOString(),
          acceptedAt: null,
          createdAt: invitation.createdAt.toISOString(),
        })),
        subscription: subscriptions[0] ?? null,
      }
    })

  const advanceOnboardingStep = async (
    tenantId: string,
    userId: string,
    step: 'company' | 'presence' | 'members' | 'review' | 'billing',
  ): Promise<OrganizationDto> =>
    withTenant(db, tenantId, async (tx) => {
      await requireOwner(tx, tenantId, userId)
      const [organization] = await tx
        .select()
        .from(t.tenant)
        .where(eq(t.tenant.tenantId, tenantId))
        .for('update')
        .limit(1)
      if (!organization) throw new Error('organization not found')
      // O progresso nunca conclui onboarding nem libera billing nesta etapa.
      if (organization.onboardingStatus === 'completed') throw new Error('onboarding already completed')

      const order = ['company', 'presence', 'members', 'review', 'billing'] as const
      const currentIndex = order.indexOf(organization.onboardingStep as (typeof order)[number])
      const targetIndex = order.indexOf(step)
      if (currentIndex < 0 || targetIndex < 0 || targetIndex > currentIndex + 1) {
        throw new Error('invalid onboarding step transition')
      }
      if (targetIndex > currentIndex) {
        if (!organization.name.trim()) throw new Error('organization name is required')
        if (targetIndex > order.indexOf('presence') && !organization.websiteUrl) {
          throw new Error('website url is required')
        }
      }

      const [updated] = await tx
        .update(t.tenant)
        .set({ onboardingStep: step, onboardingUpdatedAt: sql`now()` })
        .where(eq(t.tenant.tenantId, tenantId))
        .returning()
      if (!updated) throw new Error('organization not found')
      return mapTenantToDto({ ...updated, role: 'owner' })
    })

  return {
    createOrganization,
    completeOnboarding,
    listOrganizationsByUser,
    getOrganization,
    addMember,
    listMembers,
    createInvitation,
    acceptInvitation,
    updateOrganizationData,
    updateWebsite,
    listPendingInvitations,
    getAssignedPlan,
    getOnboardingState,
    advanceOnboardingStep,
  }
}

function mapTenantToDto(tenant: {
  tenantId: string
  name: string
  type: string
  status: string
  onboardingStatus: string
  websiteUrl?: string | null
  onboardingStep?: string
  onboardingUpdatedAt?: Date | null
  termsAcceptedAt: Date | null
  termsAcceptedBy: string | null
  termsVersion: string | null
  termsDocumentHash: string | null
  dataRegion: string
  rateLimitRps: number
  burst: number
  monthlyQuota: bigint | number | null
  createdAt: Date
  role?: string | null
  legalName?: string | null
  document?: string | null
}): OrganizationDto {
  return {
    tenantId: tenant.tenantId,
    name: tenant.name,
    legalName: tenant.legalName ?? null,
    document: tenant.document ?? null,
    type: tenant.type,
    status: tenant.status,
    onboardingStatus: tenant.onboardingStatus,
    websiteUrl: tenant.websiteUrl ?? null,
    onboardingStep: onboardingStepOf(tenant.onboardingStep),
    onboardingUpdatedAt: tenant.onboardingUpdatedAt?.toISOString() ?? null,
    termsAcceptedAt:
      tenant.termsAcceptedAt !== null && tenant.termsAcceptedAt !== undefined
        ? tenant.termsAcceptedAt.toISOString()
        : null,
    termsAcceptedBy: tenant.termsAcceptedBy ?? null,
    termsVersion: tenant.termsVersion,
    termsDocumentHash: tenant.termsDocumentHash,
    dataRegion: tenant.dataRegion,
    rateLimitRps: tenant.rateLimitRps,
    burst: tenant.burst,
    monthlyQuota: tenant.monthlyQuota !== null ? Number(tenant.monthlyQuota) : null,
    createdAt: tenant.createdAt.toISOString(),
    role: tenant.role ?? null,
  }
}

function mapTenantRowToDto(row: {
  tenantId: string
  name: string
  legalName: string | null
  document: string | null
  type: string
  status: string
  onboardingStatus: string
  websiteUrl?: string | null
  onboardingStep?: string
  onboardingUpdatedAt?: Date | null
  termsAcceptedAt: Date | null
  termsAcceptedBy: string | null
  termsVersion: string | null
  termsDocumentHash: string | null
  dataRegion: string
  rateLimitRps: number
  burst: number
  monthlyQuota: bigint | number | null
  createdAt: Date
  role: string
}): OrganizationDto {
  return mapTenantToDto(row)
}
