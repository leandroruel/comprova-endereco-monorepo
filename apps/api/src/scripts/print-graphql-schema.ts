/**
 * Imprime o schema GraphQL efetivo da API (base + módulos) em SDL.
 *
 * Usado para gerar o schema consumido pelo Relay Compiler no dashboard:
 *   pnpm graphql:schema
 *
 * O schema gerado é um artefato de desenvolvimento: deve ser regenerado
 * sempre que um módulo GraphQL mudar.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSchema, printSchema } from 'graphql'
import { loadGraphQLModules, mergeTypeDefs } from '../graphql/modules/index.js'

const here = dirname(fileURLToPath(import.meta.url))
const baseSchema = readFileSync(join(here, '../graphql/schema.graphql'), 'utf-8')
const modules = loadGraphQLModules()
const schema = buildSchema(`${baseSchema}\n\n${mergeTypeDefs(modules)}`)

process.stdout.write(`${printSchema(schema)}\n`)
