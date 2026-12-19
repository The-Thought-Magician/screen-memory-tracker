import type { Query } from '@smt/db'
import { neonQuery } from '@smt/db/query'
import { openStore, type Store } from '@smt/relay'
import { env } from './env.ts'

let query: Query | undefined
let store: Store | undefined

export function db(): Query {
  query ??= neonQuery(env('DATABASE_URL'))
  return query
}

export function relay(): Store {
  store ??= openStore(env('REDIS_URL'))
  return store
}
