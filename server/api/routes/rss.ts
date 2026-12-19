import { Hono } from 'hono'
import { env } from '../../env'
import { botMessages } from '../../i18n'
import type { AppBindings } from '../context'
import type { Runtime } from '../../runtime'
import { findChannelById } from '../../db/repo/channels'
import { findUserById } from '../../db/repo/users'
import { listRecentEvents } from '../../db/repo/events'
import { findMonitorByIdInternal } from '../../db/repo/monitors'
import { channelAcceptsEvent } from '../../notify/dispatcher'
import { renderEventMessage } from '../../notify/render'
import { safeJsonParse } from '../../../shared/utils'
import {
  renderRssFeed,
  verifyRssFeedToken,
  type RssFeedItem,
} from '../../rss/feed'

const MAX_FEED_ITEMS = 50
const RECENT_EVENT_WINDOW = 200

export function rssRoutes(runtime: Runtime): Hono<AppBindings> {
  const router = new Hono<AppBindings>()
  const db = runtime.db

  router.get('/:id/:file', (c) => {
    const channelId = Number(c.req.param('id'))
    const file = c.req.param('file')
    if (!Number.isSafeInteger(channelId) || channelId <= 0 || !file.endsWith('.xml')) {
      return c.text('Not Found', 404)
    }
    const token = file.slice(0, -4)
    const channel = findChannelById(db, channelId)
    if (
      !channel ||
      channel.type !== 'rss' ||
      channel.enabled !== 1 ||
      !verifyRssFeedToken(channel.id, channel.user_id, token)
    ) {
      return c.text('Not Found', 404)
    }
    const user = findUserById(db, channel.user_id)
    if (!user || user.status !== 'active') return c.text('Not Found', 404)

    const eventTypes = safeJsonParse<string[]>(channel.event_types_json, [])
    const events = listRecentEvents(db, user.id, RECENT_EVENT_WINDOW)
      .filter((event) => channelAcceptsEvent(eventTypes, event.type))
      .slice(0, MAX_FEED_ITEMS)

    const items: RssFeedItem[] = []
    for (const event of events) {
      const monitor = findMonitorByIdInternal(db, event.monitorId)
      if (!monitor) continue
      const message = renderEventMessage(event, monitor, user.timezone, user.ui_locale)
      const storeUrl =
        typeof event.payload.storeUrl === 'string' && event.payload.storeUrl.trim()
          ? event.payload.storeUrl
          : monitor.store_url
      items.push({
        id: event.id,
        title: message.title,
        link: storeUrl,
        html: message.html,
        createdAt: event.createdAt,
      })
    }

    const messages = botMessages(user.ui_locale)
    const xml = renderRssFeed({
      title: `${messages.appName} · ${channel.name}`,
      description: channel.name,
      link: `${env.PUBLIC_BASE_URL}/`,
      language: user.ui_locale || 'zh-CN',
      items,
    })
    c.header('content-type', 'application/rss+xml; charset=utf-8')
    c.header('cache-control', 'private, max-age=300')
    return c.body(xml)
  })

  return router
}
