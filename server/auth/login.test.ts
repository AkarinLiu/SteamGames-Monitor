import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIMITS } from '../../shared/constants'
import { openDatabase, type Db } from '../db/database'
import { createUser } from '../db/repo/users'
import { LoginService } from './login'
import { hashPassword } from './password'

const CORRECT_PASSWORD = 'correct-password-123'

let db: Db
let now: number

beforeEach(() => {
  now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  db = openDatabase(':memory:')
})

afterEach(() => {
  db.close()
  vi.restoreAllMocks()
})

async function seedUser(username = 'alice'): Promise<void> {
  createUser(db, {
    username,
    displayName: username,
    passwordHash: await hashPassword(CORRECT_PASSWORD),
    role: 'member',
    mustChangePassword: false,
  })
}

function login(service: LoginService, password: string, ip: string) {
  return service.login(db, { username: 'alice', password }, ip, null)
}

describe('LoginService brute-force protection', () => {
  it('locks the account for one hour after three failed passwords', async () => {
    await seedUser()
    const service = new LoginService()

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(login(service, 'wrong-password', `10.0.0.${attempt}`)).rejects.toMatchObject({
        status: 401,
      })
    }

    await expect(login(service, 'wrong-password', '10.0.0.2')).rejects.toMatchObject({
      status: 429,
      code: 'too_many_requests',
      details: { retryAfterSeconds: 3600, maxAttempts: 3 },
    })

    // The lock applies to the account, even from a different IP.
    await expect(login(service, CORRECT_PASSWORD, '10.0.0.99')).rejects.toMatchObject({
      status: 429,
    })

    now += LIMITS.loginLockoutMs - 1
    await expect(login(service, CORRECT_PASSWORD, '10.0.0.99')).rejects.toMatchObject({
      status: 429,
    })

    now += 1
    const result = await login(service, CORRECT_PASSWORD, '10.0.0.99')
    expect(result.user.username).toBe('alice')
  })

  it('resets the failure counter after a successful login', async () => {
    await seedUser()
    const service = new LoginService()

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(login(service, 'wrong-password', '10.0.0.1')).rejects.toMatchObject({
        status: 401,
      })
    }
    await expect(login(service, CORRECT_PASSWORD, '10.0.0.1')).resolves.toBeTruthy()

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(login(service, 'wrong-password', '10.0.0.1')).rejects.toMatchObject({
        status: 401,
      })
    }
    await expect(login(service, CORRECT_PASSWORD, '10.0.0.1')).resolves.toBeTruthy()
  })
})
