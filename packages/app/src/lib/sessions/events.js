import { SOCKET_EVENTS } from '../realtime/events.js'

/**
 * What a room-session socket event means for this client.
 *
 * The server publishes `session.created`, `session.updated` and
 * `session.deleted` on the room channel with `{ room_id, session_id }`.
 * The session plugin turns this policy into teardown or refresh work.
 *
 * @param {{ event?: string, session_id?: string, room_id?: string }} event
 * @param {{ joinedSessionId?: string | null }} [context]
 * @returns {{ kind: 'ignore' } |
 *   { kind: 'deleted', sessionId: string, joined: boolean } |
 *   { kind: 'refresh', sessionId: string, roomId: string | null }}
 */
export function interpretSessionEvent(event, { joinedSessionId = null } = {}) {
  const sessionId = event?.session_id
  if (!sessionId) return { kind: 'ignore' }

  if (event.event === SOCKET_EVENTS.sessionDeleted) {
    return { kind: 'deleted', sessionId, joined: joinedSessionId === sessionId }
  }
  if (event.event === SOCKET_EVENTS.sessionCreated || event.event === SOCKET_EVENTS.sessionUpdated) {
    return { kind: 'refresh', sessionId, roomId: event.room_id ?? null }
  }
  return { kind: 'ignore' }
}
