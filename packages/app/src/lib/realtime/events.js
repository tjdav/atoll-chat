/**
 * Socket event names.
 *
 * The server publishes these on the user/room channels, and the client also
 * emits a few local signals (`socket:reconnect`). Keep them in one place so a
 * rename cannot silently desync a publisher and its listeners.
 */
export const SOCKET_EVENTS = Object.freeze({
  // Local client signal
  reconnect: 'socket:reconnect',

  // Messages and reactions
  messageNew: 'message.new',
  messageEdited: 'message.edited',
  messageDeleted: 'message.deleted',
  reactionAdded: 'reaction.added',
  reactionRemoved: 'reaction.removed',
  readCount: 'read.count',

  // Rooms
  roomUpdated: 'room.updated',
  roomMemberAdded: 'room.member_added',
  roomMemberRemoved: 'room.member_removed',
  roomDeleted: 'room.deleted',
  roomOrderSync: 'room_order.sync',
  epochUpdated: 'epoch.updated',
  publisherKeyUpdated: 'room.publisher_key_updated',
  deviceRevoked: 'device.revoked',

  // Typing
  typingStart: 'client-typing.start',
  typingStop: 'client-typing.stop',

  // MLS
  mlsWelcomeReady: 'mls.welcome_ready',
  mlsAddPending: 'mls.add_pending',

  // Sessions
  sessionCreated: 'session.created',
  sessionUpdated: 'session.updated',
  sessionDeleted: 'session.deleted',
  sessionSignal: 'session.signal',

  // Calls and P2P
  callStarted: 'call.started',
  callAnswered: 'call.answered',
  callEnded: 'call.ended',
  callSignal: 'call.signal',
  p2pSignal: 'p2p.signal',

  // Preferences
  preferenceUpdated: 'preference.updated',

  // User profile
  userUpdated: 'user.updated'
})
