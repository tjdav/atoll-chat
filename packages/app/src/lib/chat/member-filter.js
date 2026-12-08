/**
 * Removes members the caller has blocked from a member list.
 *
 * @param {Array<{ user_id?: string }>} members
 * @param {(userId: string) => boolean} [isBlocked]
 */
export function visibleMembers(members, isBlocked) {
  if (!Array.isArray(members)) return []
  if (typeof isBlocked !== 'function') return [...members]
  return members.filter((member) => !isBlocked(member?.user_id))
}
