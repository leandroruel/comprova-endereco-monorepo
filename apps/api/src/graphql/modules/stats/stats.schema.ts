export const statsTypeDefs = `
  "Contagem agrupada por chave (tipo de documento, veredito, etc.)."
  type CountEntry {
    key: String!
    count: Int!
  }

  type Stats {
    total: Int!
    uniqueDocuments: Int!
    byDocType: [CountEntry!]!
    byVerdict: [CountEntry!]!
    completed: Int!
    partial: Int!
    failed: Int!
    avgConfidence: Float!
    avgScore: Float!
  }

  extend type Query {
    "Estatísticas agregadas do tenant (somente sessão admin)."
    stats(tenantId: ID!): Stats!
  }
`
