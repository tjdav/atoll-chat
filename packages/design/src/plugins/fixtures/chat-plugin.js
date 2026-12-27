import { definePlugin } from 'coralite'

export default definePlugin({
  name: 'chat',
  client: {
    context: () => () => ({
      listPeerNames: async () => ({}),
      createRoom: async (name) => ({ id: 'room-gallery', name }),
      updateRoomMetadata: async () => null,
      uploadAttachment: async () => null,
      attachmentPreviewUrl: () => '',
      loadAttachmentPreview: async () => null
    })
  }
})
