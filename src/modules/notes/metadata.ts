import { tagKey } from '@/shared/tags'

export const FAVORITE_NOTE_TAG = '收藏'
export const UNTITLED_NOTE = '未命名笔记'

export function isFavoriteTag(tag: unknown): boolean {
  return typeof tag === 'string' && tagKey(tag) === FAVORITE_NOTE_TAG
}

export function isFavoriteNote(tags: unknown): boolean {
  return Array.isArray(tags) && tags.some(isFavoriteTag)
}

export function readNoteTags(tags: unknown): string[] {
  return Array.isArray(tags) ? tags.filter((tag): tag is string => typeof tag === 'string') : []
}

/** 与笔记编辑器一致，统计正文中除空白外的字符。 */
export function wordCount(markdown: string): number {
  return markdown.replace(/\s/g, '').length
}
