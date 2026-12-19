import { afterEach, describe, expect, it, vi } from 'vitest'
import { openDatabase, type Db } from '../../db/database'
import { createUser } from '../../db/repo/users'
import { SteamRateLimiter } from '../../monitor/rateLimiter'
import { executeCommand, type CommandActor, type CommandServices } from './executor'

let db: Db

afterEach(() => {
  vi.unstubAllGlobals()
  db?.close()
})

function setup() {
  db = openDatabase(':memory:')
  const user = createUser(db, {
    username: 'owner',
    displayName: 'Owner',
    passwordHash: 'x',
    role: 'admin',
    region: 'cn',
    language: 'schinese',
    timezone: 'Asia/Shanghai',
    onboardedAt: Date.now(),
    mustChangePassword: false,
  })
  const services: CommandServices = {
    db,
    limiter: new SteamRateLimiter(),
    cacheTtlMs: 600_000,
    maxTotalMonitors: 2000,
    checkMonitor: async () => ({
      monitorId: 0,
      status: 'skipped',
      eventsCreated: 0,
      deliveriesCreated: 0,
    }),
  }
  const actor: CommandActor = {
    botAppId: 1,
    platform: 'feishu',
    chatId: 'chat-1',
    platformUserId: 'ou_owner',
    role: 'viewer',
  }
  return { user, services, actor }
}

describe('/search command', () => {
  it('searches the Steam store and lets viewers use it', async () => {
    const fetchMock = vi.fn<() => Promise<Response>>(async () => {
      return new Response(
        JSON.stringify({
          success: true,
          items: [
            {
              type: 'game',
              id: 1091500,
              name: 'Cyberpunk 2077',
              price: { final: 14900, final_formatted: '¥ 149.00' },
            },
            { type: 'dlc', id: 123, name: 'Cyberpunk DLC' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const { user, services, actor } = setup()

    const result = await executeCommand(services, actor, user, '/search cyberpunk --limit 2')
    expect(result.ok).toBe(true)
    expect(result.lines.join('\n')).toContain('Steam 搜索结果「cyberpunk」')
    expect(result.lines.join('\n')).toContain('Cyberpunk 2077（1091500）· ¥ 149.00')
    expect(result.lines.join('\n')).toContain('Cyberpunk DLC（123）· 暂无价格')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('returns usage text when the keyword is missing', async () => {
    const { user, services, actor } = setup()
    const result = await executeCommand(services, actor, user, '/search')
    expect(result.ok).toBe(false)
    expect(result.result).toBe('error')
    expect(result.lines.join('\n')).toContain('用法：/search')
  })

  it('reports Steam search failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<() => Promise<Response>>(async () => {
        throw new TypeError('network down')
      }),
    )
    const { user, services, actor } = setup()
    const result = await executeCommand(services, actor, user, '/search hollow knight')
    expect(result.ok).toBe(false)
    expect(result.lines.join('\n')).toContain('无法连接 Steam 商店')
  })
})
