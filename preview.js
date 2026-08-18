class PreviewEvents {
    constructor() { this.listeners = new Map(); }
    on(name, handler) {
        const list = this.listeners.get(name) || [];
        list.push(handler);
        this.listeners.set(name, list);
    }
    off(name, handler) {
        this.listeners.set(name, (this.listeners.get(name) || []).filter(item => item !== handler));
    }
    removeListener(name, handler) { this.off(name, handler); }
    async emit(name, ...args) {
        for (const handler of this.listeners.get(name) || []) await handler(...args);
    }
}

const eventSource = new PreviewEvents();
const context = {
    name1: '我',
    name2: '林澄',
    chat: [
        { is_user: true, name: '我', mes: '今天下班后可能会去河边走走。' },
        { is_user: false, name: '林澄', mes: '那边晚上风大，记得带一件外套。' },
    ],
    chatMetadata: {},
    extensionSettings: {},
    eventSource,
    eventTypes: {
        MESSAGE_RECEIVED: 'message_received',
        GENERATION_STARTED: 'generation_started',
        CHAT_CHANGED: 'chat_changed',
        CHAT_LOADED: 'chat_loaded',
    },
    setExtensionPrompt(_key, value) { this.previewPrompt = value; },
    saveMetadataDebounced() {},
    saveSettingsDebounced() {},
    async saveMetadata() {},
    async generateRaw() {
        const store = this.chatMetadata.worldline_phone_v1;
        const contact = store?.contacts?.[0];
        return JSON.stringify({
            updates: contact ? [{
                contactId: contact.id,
                requestStatus: contact.status === 'candidate'
                    ? 'incoming'
                    : (contact.status === 'pending' ? 'accepted' : 'unchanged'),
                relationship: '正在变得熟悉的朋友',
                replies: contact.status === 'candidate'
                    ? [{ text: '既然已经聊了这么久，要不要也保持联系？' }]
                    : (contact.status === 'pending' ? [{ text: '好呀，等你回来告诉我一声。' }] : []),
                memoryAdd: [{ summary: '用户说下班后可能去河边散步。', kind: 'narrative', importance: 3 }],
                memorySupersedeIds: [],
            }] : [],
        });
    },
};

globalThis.__WORLDLINE_PHONE_PREVIEW_CONTEXT__ = context;
await import('./index.js');

document.getElementById('preview-open')?.addEventListener('click', () => globalThis.worldlinePhone?.open());
document.getElementById('preview-receive')?.addEventListener('click', async () => {
    const index = context.chat.push({ is_user: false, name: context.name2, mes: '我刚忙完，看到你的消息了。' }) - 1;
    await eventSource.emit('message_received', index, 'normal');
});
document.getElementById('preview-reset')?.addEventListener('click', () => {
    context.chatMetadata = {};
    globalThis.worldlinePhone?.destroy();
    location.reload();
});
