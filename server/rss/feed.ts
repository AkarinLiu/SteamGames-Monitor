import { createHmac } from 'node:crypto'
import { env } from '../env'
import { safeEqualString } from '../lib/ids'
import type { ChannelRow } from '../db/rows'

export function rssFeedToken(channelId: number, userId: number): string {
  return createHmac('sha256', env.APP_SECRET)
    .update(`rss-feed:${channelId}:${userId}`)
    .digest('base64url')
}

export function rssFeedPath(channel: Pick<ChannelRow, 'id' | 'user_id'>): string {
  return `/rss/${channel.id}/${rssFeedToken(channel.id, channel.user_id)}.xml`
}

export function rssFeedUrl(channel: Pick<ChannelRow, 'id' | 'user_id'>): string {
  return `${env.PUBLIC_BASE_URL}${rssFeedPath(channel)}`
}

export function verifyRssFeedToken(
  channelId: number,
  userId: number,
  token: string,
): boolean {
  return safeEqualString(rssFeedToken(channelId, userId), token)
}

export function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

export interface RssFeedItem {
  id: number
  title: string
  link: string
  html: string
  createdAt: number
}

export function renderRssFeed(input: {
  title: string
  description: string
  link: string
  language: string
  items: RssFeedItem[]
}): string {
  const itemsXml = input.items
    .map(
      (item) => `    <item>
      <title>${escapeXml(item.title)}</title>
      <link>${escapeXml(item.link)}</link>
      <guid isPermaLink="false">steamgames-monitor:event:${item.id}</guid>
      <pubDate>${new Date(item.createdAt).toUTCString()}</pubDate>
      <description>${escapeXml(item.html)}</description>
    </item>`,
    )
    .join('\n')

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${escapeXml(input.title)}</title>
    <link>${escapeXml(input.link)}</link>
    <description>${escapeXml(input.description)}</description>
    <language>${escapeXml(input.language)}</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
    <generator>SteamGames-Monitor</generator>
${itemsXml}${itemsXml ? '\n' : ''}  </channel>
</rss>
`
}
