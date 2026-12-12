export const m2mTypeDefs = `
  "Credencial de API da organização (segredo nunca é reexposto)."
  type ApiKey {
    id: ID!
    apiKeyId: ID!
    tenantId: ID!
    keyPrefix: String!
    scopes: [String!]!
    keyType: String!
    revokedAt: String
    expiresAt: String
    lastUsedAt: String
    createdAt: String!
  }

  extend type Query {
    "Credenciais ativas da organização (somente sessão de dashboard)."
    apiKeys(tenantId: ID!): [ApiKey!]!
  }
`
