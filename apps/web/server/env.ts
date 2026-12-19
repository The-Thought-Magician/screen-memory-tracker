const NAMES = ['DATABASE_URL', 'REDIS_URL', 'APP_ORIGIN', 'SESSION_SECRET'] as const
const MIN_SECRET_CHARS = 32

export function env(name: (typeof NAMES)[number]): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  if (name === 'SESSION_SECRET' && value.length < MIN_SECRET_CHARS) {
    throw new Error(`SESSION_SECRET must be at least ${MIN_SECRET_CHARS} characters`)
  }
  return value
}

export function relyingParty(): { id: string; origin: string; name: string } {
  const origin = new URL(env('APP_ORIGIN')).origin
  return { id: new URL(origin).hostname, origin, name: 'Screen Memory' }
}
