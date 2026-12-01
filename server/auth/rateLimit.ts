export interface RateLimitResult {
  allowed: boolean
  retryAfterMs: number
  remaining: number
}

interface LoginAttemptState {
  failures: number
  lastFailureAt: number
  lockedUntil: number
}

/**
 * Locks an account after a fixed number of consecutive failed logins.
 *
 * Unlike a sliding window, the cooldown starts when the limit is reached and
 * always lasts the full lockout duration. A successful login clears the state,
 * and stale failure counters expire on their own so old mistakes do not count
 * against a later attempt.
 */
export class LoginLockoutLimiter {
  private readonly attempts = new Map<string, LoginAttemptState>()

  constructor(
    private readonly maxAttempts: number,
    private readonly lockoutMs: number,
  ) {}

  check(key: string, now = Date.now()): RateLimitResult {
    const state = this.attempts.get(key)
    if (!state) return { allowed: true, retryAfterMs: 0, remaining: this.maxAttempts }
    if (state.lockedUntil > now) {
      return { allowed: false, retryAfterMs: state.lockedUntil - now, remaining: 0 }
    }
    if (state.lockedUntil > 0 || now - state.lastFailureAt >= this.lockoutMs) {
      this.attempts.delete(key)
      return { allowed: true, retryAfterMs: 0, remaining: this.maxAttempts }
    }
    return {
      allowed: true,
      retryAfterMs: 0,
      remaining: Math.max(0, this.maxAttempts - state.failures),
    }
  }

  recordFailure(key: string, now = Date.now()): RateLimitResult {
    const current = this.check(key, now)
    if (!current.allowed) return current

    const state = this.attempts.get(key) ?? {
      failures: 0,
      lastFailureAt: now,
      lockedUntil: 0,
    }
    state.failures += 1
    state.lastFailureAt = now
    if (state.failures >= this.maxAttempts) {
      state.lockedUntil = now + this.lockoutMs
      this.attempts.set(key, state)
      return { allowed: false, retryAfterMs: this.lockoutMs, remaining: 0 }
    }
    this.attempts.set(key, state)
    return {
      allowed: true,
      retryAfterMs: 0,
      remaining: Math.max(0, this.maxAttempts - state.failures),
    }
  }

  reset(key: string): void {
    this.attempts.delete(key)
  }

  purge(now = Date.now()): void {
    for (const [key, state] of this.attempts) {
      if (state.lockedUntil > now) continue
      if (state.lockedUntil > 0 || now - state.lastFailureAt >= this.lockoutMs) {
        this.attempts.delete(key)
      }
    }
  }

  get size(): number {
    return this.attempts.size
  }
}

export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>()

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  check(key: string, now = Date.now()): RateLimitResult {
    const entries = this.prune(key, now)
    const remaining = Math.max(0, this.max - entries.length)
    if (entries.length < this.max) {
      return { allowed: true, retryAfterMs: 0, remaining }
    }
    const oldest = entries[0] ?? now
    return {
      allowed: false,
      retryAfterMs: Math.max(0, oldest + this.windowMs - now),
      remaining: 0,
    }
  }

  hit(key: string, now = Date.now()): void {
    const entries = this.prune(key, now)
    entries.push(now)
    this.hits.set(key, entries)
  }

  reset(key: string): void {
    this.hits.delete(key)
  }

  purge(now = Date.now()): void {
    for (const key of this.hits.keys()) {
      this.prune(key, now)
    }
  }

  get size(): number {
    return this.hits.size
  }

  private prune(key: string, now: number): number[] {
    const cutoff = now - this.windowMs
    const entries = (this.hits.get(key) ?? []).filter((timestamp) => timestamp > cutoff)
    if (entries.length === 0) {
      if (this.hits.has(key)) this.hits.delete(key)
      return []
    }
    this.hits.set(key, entries)
    return entries
  }
}
