import { LIMITS } from '../../shared/constants'
import type { LoginInput } from '../../shared/schemas'
import type { Db } from '../db/database'
import { findUserByUsername, findUserById, touchLastLogin } from '../db/repo/users'
import { writeAudit } from '../db/repo/audit'
import { writeLoginLog } from '../db/repo/loginLogs'
import type { UserRow } from '../db/rows'
import { tooManyRequests, unauthorized } from '../lib/errors'
import { verifyPassword } from './password'
import { issueSession, type IssuedSession } from './session'
import { LoginLockoutLimiter, SlidingWindowLimiter } from './rateLimit'

const DUMMY_HASH = `scrypt$32768$8$1$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(32).toString('base64')}`

function rateLimitError(message: string, retryAfterMs: number) {
  return tooManyRequests(message, {
    retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
    maxAttempts: LIMITS.loginMaxAttempts,
  })
}

function accountLockedError(retryAfterMs: number) {
  const minutes = Math.max(1, Math.ceil(retryAfterMs / 60_000))
  return rateLimitError(`密码错误次数过多，请在 ${minutes} 分钟后重试`, retryAfterMs)
}

export interface LoginResult {
  user: UserRow
  session: IssuedSession
}

export class LoginService {
  private readonly accountLimiter = new LoginLockoutLimiter(
    LIMITS.loginMaxAttempts,
    LIMITS.loginLockoutMs,
  )
  private readonly ipLimiter = new SlidingWindowLimiter(
    LIMITS.loginIpMaxAttempts,
    LIMITS.loginIpWindowMs,
  )

  async login(
    db: Db,
    input: LoginInput,
    ip: string,
    userAgent: string | null,
  ): Promise<LoginResult> {
    const username = input.username.trim().toLowerCase()
    const accountKey = `user|${username}`
    const ipKey = `ip|${ip}`

    const accountLimit = this.accountLimiter.check(accountKey)
    if (!accountLimit.allowed) {
      throw accountLockedError(accountLimit.retryAfterMs)
    }
    const ipLimit = this.ipLimiter.check(ipKey)
    if (!ipLimit.allowed) {
      throw rateLimitError('登录尝试过于频繁，请稍后再试', ipLimit.retryAfterMs)
    }

    const row = findUserByUsername(db, input.username)
    const valid = await verifyPassword(input.password, row?.password_hash ?? DUMMY_HASH)
    if (!row || !valid || row.status !== 'active') {
      const accountAttempt = this.accountLimiter.recordFailure(accountKey)
      this.ipLimiter.hit(ipKey)
      const reason = !row ? 'user_not_found' : !valid ? 'password_wrong' : 'user_disabled'
      writeLoginLog(db, {
        userId: row?.id ?? null,
        username: input.username,
        ip,
        userAgent,
        success: false,
        reason,
      })
      writeAudit(db, {
        actorUserId: row?.id ?? null,
        action: 'auth.login_failed',
        target: row ? `user:${row.id}` : null,
        detail: { username: input.username, reason },
        ip,
      })
      if (!accountAttempt.allowed) {
        throw accountLockedError(accountAttempt.retryAfterMs)
      }
      throw unauthorized('用户名或密码错误')
    }

    this.accountLimiter.reset(accountKey)
    touchLastLogin(db, row.id)
    writeLoginLog(db, {
      userId: row.id,
      username: row.username,
      ip,
      userAgent,
      success: true,
    })
    const session = issueSession(db, row.id, ip, userAgent)
    writeAudit(db, {
      actorUserId: row.id,
      action: 'auth.login',
      target: `user:${row.id}`,
      ip,
    })
    return { user: findUserById(db, row.id) as UserRow, session }
  }

  purge(): void {
    const now = Date.now()
    this.accountLimiter.purge(now)
    this.ipLimiter.purge(now)
  }
}
