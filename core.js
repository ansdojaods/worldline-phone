export const EXTENSION_ID = 'worldline-phone';
export const STORE_KEY = 'worldline_phone_v1';
export const SCHEMA_VERSION = 1;

export const CHANNELS = Object.freeze({
    automatic: '自动判断',
    modern: '现代即时通讯',
    historical: '书信 / 口信',
    fantasy: '超自然通讯',
    scifi: '未来通讯',
    lowtech: '低技术传讯',
});

export const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    autoSync: true,
    injectionEnabled: true,
    injectionDepth: 2,
    allowProactiveMessages: true,
    allowIncomingRequests: true,
    maxMessagesPerConversation: 120,
    maxMemoriesPerContact: 40,
    responseLength: 1800,
});

const CONTACT_STATUSES = new Set(['candidate', 'pending', 'incoming', 'accepted', 'declined']);
const MESSAGE_STATUSES = new Set(['pending', 'sent']);
const MEMORY_KINDS = new Set(['conversation', 'narrative', 'relationship', 'promise', 'preference']);

function clone(value) {
    if (typeof structuredClone === 'function') return structuredClone(value);
    return JSON.parse(JSON.stringify(value));
}

function numberInRange(value, minimum, maximum, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(maximum, Math.max(minimum, Math.round(number)));
}

export function cleanText(value, maximum = 2000) {
    return String(value ?? '')
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
        .replace(/\r\n?/g, '\n')
        .trim()
        .slice(0, maximum);
}

export function makeId(prefix = 'item') {
    const random = globalThis.crypto?.randomUUID?.()
        || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    return `${prefix}-${random}`;
}

function isoDate(value = null) {
    const parsed = value ? new Date(value) : new Date();
    return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

export function normalizeSettings(raw = {}) {
    return {
        ...DEFAULT_SETTINGS,
        enabled: raw.enabled !== false,
        autoSync: raw.autoSync !== false,
        injectionEnabled: raw.injectionEnabled !== false,
        injectionDepth: numberInRange(raw.injectionDepth, 0, 8, DEFAULT_SETTINGS.injectionDepth),
        allowProactiveMessages: raw.allowProactiveMessages !== false,
        allowIncomingRequests: raw.allowIncomingRequests !== false,
        maxMessagesPerConversation: numberInRange(raw.maxMessagesPerConversation, 30, 300, DEFAULT_SETTINGS.maxMessagesPerConversation),
        maxMemoriesPerContact: numberInRange(raw.maxMemoriesPerContact, 10, 100, DEFAULT_SETTINGS.maxMemoriesPerContact),
        responseLength: numberInRange(raw.responseLength, 600, 6000, DEFAULT_SETTINGS.responseLength),
    };
}

function normalizeMemory(item = {}) {
    const status = item.status === 'superseded' ? 'superseded' : 'active';
    return {
        id: cleanText(item.id, 100) || makeId('memory'),
        summary: cleanText(item.summary, 420),
        kind: MEMORY_KINDS.has(item.kind) ? item.kind : 'narrative',
        importance: numberInRange(item.importance, 1, 5, 3),
        sourceMessageId: Number.isInteger(Number(item.sourceMessageId)) ? Number(item.sourceMessageId) : null,
        status,
        updatedAt: isoDate(item.updatedAt),
    };
}

function normalizeContact(item = {}) {
    const id = cleanText(item.id, 100) || makeId('contact');
    const channel = Object.hasOwn(CHANNELS, item.channel) ? item.channel : 'automatic';
    const memories = Array.isArray(item.memories)
        ? item.memories.map(normalizeMemory).filter(memory => memory.summary)
        : [];
    return {
        id,
        name: cleanText(item.name, 80) || '未命名联系人',
        handle: cleanText(item.handle, 80),
        profile: cleanText(item.profile, 800),
        relationship: cleanText(item.relationship, 240) || '尚未建立稳定关系',
        channel,
        status: CONTACT_STATUSES.has(item.status) ? item.status : 'pending',
        requestDirection: item.requestDirection === 'incoming' || ['candidate', 'incoming'].includes(item.status)
            ? 'incoming'
            : 'outgoing',
        createdAt: isoDate(item.createdAt),
        updatedAt: isoDate(item.updatedAt),
        acceptedAt: item.acceptedAt ? isoDate(item.acceptedAt) : null,
        memories,
    };
}

function normalizeMessage(item = {}) {
    const sender = item.sender === 'contact' || item.sender === 'system' ? item.sender : 'user';
    return {
        id: cleanText(item.id, 100) || makeId('message'),
        sender,
        text: cleanText(item.text, 1200),
        status: MESSAGE_STATUSES.has(item.status) ? item.status : 'sent',
        source: item.source === 'sync' ? 'sync' : 'phone',
        createdAt: isoDate(item.createdAt),
    };
}

function normalizeConversation(item = {}) {
    const messages = Array.isArray(item.messages)
        ? item.messages.map(normalizeMessage).filter(message => message.text)
        : [];
    return {
        id: cleanText(item.id, 100) || makeId('conversation'),
        contactId: cleanText(item.contactId, 100),
        messages,
        updatedAt: isoDate(item.updatedAt),
    };
}

export function createStore() {
    return {
        schemaVersion: SCHEMA_VERSION,
        revision: 0,
        contacts: [],
        conversations: [],
        pendingNarrativeIds: [],
        lastProcessedMessageId: -1,
        sync: {
            phase: 'idle',
            message: '等待正文或手机消息',
            lastError: '',
            lastRunAt: null,
        },
        updatedAt: new Date().toISOString(),
    };
}

export function normalizeStore(raw = {}) {
    const base = createStore();
    const contacts = Array.isArray(raw.contacts)
        ? raw.contacts.map(normalizeContact)
        : [];
    const contactIds = new Set(contacts.map(contact => contact.id));
    const conversations = Array.isArray(raw.conversations)
        ? raw.conversations.map(normalizeConversation).filter(item => contactIds.has(item.contactId))
        : [];
    const knownConversationContacts = new Set(conversations.map(item => item.contactId));

    for (const contact of contacts) {
        if (!knownConversationContacts.has(contact.id)) {
            conversations.push({
                id: makeId('conversation'),
                contactId: contact.id,
                messages: [],
                updatedAt: contact.updatedAt,
            });
        }
    }

    return {
        ...base,
        schemaVersion: SCHEMA_VERSION,
        revision: Math.max(0, Number(raw.revision) || 0),
        contacts,
        conversations,
        pendingNarrativeIds: Array.isArray(raw.pendingNarrativeIds)
            ? [...new Set(raw.pendingNarrativeIds.map(Number).filter(Number.isInteger))].slice(-24)
            : [],
        lastProcessedMessageId: Number.isInteger(Number(raw.lastProcessedMessageId))
            ? Number(raw.lastProcessedMessageId)
            : -1,
        sync: {
            ...base.sync,
            ...(raw.sync && typeof raw.sync === 'object' ? raw.sync : {}),
            phase: ['idle', 'pending', 'running', 'error'].includes(raw.sync?.phase) ? raw.sync.phase : 'idle',
            message: cleanText(raw.sync?.message, 240) || base.sync.message,
            lastError: cleanText(raw.sync?.lastError, 500),
            lastRunAt: raw.sync?.lastRunAt ? isoDate(raw.sync.lastRunAt) : null,
        },
        updatedAt: isoDate(raw.updatedAt),
    };
}

function bump(store) {
    store.revision = Math.max(0, Number(store.revision) || 0) + 1;
    store.updatedAt = new Date().toISOString();
    return store;
}

export function addContact(rawStore, input = {}) {
    const store = normalizeStore(rawStore);
    const name = cleanText(input.name, 80);
    if (!name) throw new Error('联系人名称不能为空');
    const existing = store.contacts.find(contact => contact.name.toLocaleLowerCase() === name.toLocaleLowerCase());
    if (existing?.status === 'candidate') {
        existing.status = 'pending';
        existing.requestDirection = 'outgoing';
        existing.updatedAt = new Date().toISOString();
        const conversation = store.conversations.find(item => item.contactId === existing.id);
        conversation.messages.push({
            id: makeId('message'),
            sender: 'system',
            text: '已发出建立联系的请求，等待正文结束后同步结果。',
            status: 'pending',
            source: 'phone',
            createdAt: new Date().toISOString(),
        });
        bump(store);
        return { store, contact: existing, created: true, converted: true };
    }
    if (existing) return { store, contact: existing, created: false };

    const contact = normalizeContact({
        id: makeId('contact'),
        name,
        handle: input.handle,
        profile: input.profile,
        relationship: input.relationship,
        channel: input.channel,
        status: 'pending',
        requestDirection: 'outgoing',
    });
    store.contacts.push(contact);
    store.conversations.push({
        id: makeId('conversation'),
        contactId: contact.id,
        messages: [{
            id: makeId('message'),
            sender: 'system',
            text: '已发出建立联系的请求，等待正文结束后同步结果。',
            status: 'pending',
            source: 'phone',
            createdAt: new Date().toISOString(),
        }],
        updatedAt: new Date().toISOString(),
    });
    bump(store);
    return { store, contact, created: true };
}

export function ensureIncomingCandidate(rawStore, input = {}) {
    const store = normalizeStore(rawStore);
    const name = cleanText(input.name, 80);
    if (!name) return { store, contact: null, created: false };
    const existing = store.contacts.find(contact => contact.name.toLocaleLowerCase() === name.toLocaleLowerCase());
    if (existing) return { store, contact: existing, created: false };

    const contact = normalizeContact({
        id: makeId('contact'),
        name,
        handle: input.handle,
        profile: input.profile,
        relationship: input.relationship || '当前主聊天角色',
        channel: input.channel,
        status: 'candidate',
        requestDirection: 'incoming',
    });
    store.contacts.push(contact);
    store.conversations.push({
        id: makeId('conversation'),
        contactId: contact.id,
        messages: [],
        updatedAt: new Date().toISOString(),
    });
    bump(store);
    return { store, contact, created: true };
}

export function resolveIncomingRequest(rawStore, contactId, accepted) {
    const store = normalizeStore(rawStore);
    const contact = store.contacts.find(item => item.id === contactId);
    if (!contact || contact.status !== 'incoming') return store;
    const now = new Date().toISOString();
    contact.status = accepted ? 'accepted' : 'declined';
    contact.acceptedAt = accepted ? now : null;
    contact.updatedAt = now;
    const conversation = store.conversations.find(item => item.contactId === contact.id);
    conversation?.messages.push({
        id: makeId('message'),
        sender: 'system',
        text: accepted ? `你接受了${contact.name}的联系请求。` : `你拒绝了${contact.name}的联系请求。`,
        status: 'sent',
        source: 'phone',
        createdAt: now,
    });
    if (conversation) conversation.updatedAt = now;
    store.sync.phase = 'idle';
    store.sync.message = accepted ? '已建立联系' : '已拒绝联系请求';
    return bump(store);
}

export function appendUserMessage(rawStore, contactId, text, settings = DEFAULT_SETTINGS) {
    const store = normalizeStore(rawStore);
    const contact = store.contacts.find(item => item.id === contactId);
    if (!contact) throw new Error('联系人不存在');
    if (contact.status !== 'accepted') throw new Error('对方尚未接受联系请求');
    const messageText = cleanText(text, 1200);
    if (!messageText) throw new Error('消息不能为空');
    const conversation = store.conversations.find(item => item.contactId === contactId);
    conversation.messages.push({
        id: makeId('message'),
        sender: 'user',
        text: messageText,
        status: 'pending',
        source: 'phone',
        createdAt: new Date().toISOString(),
    });
    const limit = normalizeSettings(settings).maxMessagesPerConversation;
    conversation.messages = conversation.messages.slice(-limit);
    conversation.updatedAt = new Date().toISOString();
    contact.updatedAt = conversation.updatedAt;
    bump(store);
    return store;
}

export function deleteMemory(rawStore, contactId, memoryId) {
    const store = normalizeStore(rawStore);
    const contact = store.contacts.find(item => item.id === contactId);
    if (!contact) return store;
    contact.memories = contact.memories.filter(memory => memory.id !== memoryId);
    contact.updatedAt = new Date().toISOString();
    return bump(store);
}

export function markNarrativePending(rawStore, messageId) {
    const store = normalizeStore(rawStore);
    const id = Number(messageId);
    if (Number.isInteger(id) && !store.pendingNarrativeIds.includes(id)) {
        store.pendingNarrativeIds.push(id);
        store.pendingNarrativeIds = store.pendingNarrativeIds.slice(-24);
    }
    store.sync.phase = 'pending';
    store.sync.message = '正文已完成，通讯同步正在排队';
    return bump(store);
}

export function hasPendingWork(rawStore, rawSettings = {}) {
    const store = normalizeStore(rawStore);
    const settings = normalizeSettings(rawSettings);
    if (store.pendingNarrativeIds.length) return true;
    if (store.contacts.some(contact => contact.status === 'pending')) return true;
    if (settings.allowIncomingRequests && store.contacts.some(contact => contact.status === 'candidate')) return true;
    return store.conversations.some(conversation => conversation.messages.some(message => message.status === 'pending'));
}

function channelRule(channel) {
    return {
        modern: '可以使用已建立的现代即时通讯，但仍要尊重离线、屏蔽和人物意愿。',
        historical: '使用书信、口信、信使或时代内合理渠道；不得默认即时送达。',
        fantasy: '只使用设定已证明存在的传讯术、使魔、通讯水晶等，并遵守距离、消耗与权限。',
        scifi: '使用设定已证明存在的终端、通讯器或网络，并遵守距离、信号和延迟。',
        lowtech: '使用当面转告、纸条、记号或可信的低技术路径；没有送达路径时继续等待。',
        automatic: '根据正文和角色资料判断真实可用的通讯方式；不得因为 UI 像手机就凭空创造现代科技。',
    }[channel] || '';
}

function recentConversationLines(conversation, maximum = 8) {
    return conversation.messages.slice(-maximum).map(message => {
        const speaker = message.sender === 'user' ? '用户' : (message.sender === 'contact' ? '角色' : '系统');
        const pending = message.status === 'pending' ? '（待同步）' : '';
        return `- ${speaker}${pending}: ${cleanText(message.text, 500)}`;
    });
}

export function buildCommunicationInjection(rawStore, rawSettings = {}) {
    const store = normalizeStore(rawStore);
    const settings = normalizeSettings(rawSettings);
    if (!settings.enabled || !settings.injectionEnabled) return '';

    const activeContacts = store.contacts
        .filter(contact => contact.status === 'accepted')
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 6);
    const pendingContacts = store.contacts.filter(contact => contact.status === 'pending').slice(0, 4);
    const incomingContacts = store.contacts.filter(contact => contact.status === 'incoming').slice(0, 4);
    if (!activeContacts.length && !pendingContacts.length && !incomingContacts.length) return '';

    const lines = [
        '<worldline_phone_context>',
        '这是当前聊天中的通讯记录与角色私有记忆。通讯界面只是观察入口，不证明世界中存在智能手机。',
        '通讯里说过的计划、位置和承诺不自动成为已发生的客观事实；只有正文真正确认后才可当作事实。',
        '每条记忆只属于对应角色。其他角色不得无来源地共享这些信息。',
    ];

    for (const contact of pendingContacts) {
        lines.push(`[待建立联系｜${contact.name}] ${channelRule(contact.channel)}`);
    }

    for (const contact of incomingContacts) {
        lines.push(`[收到联系请求｜${contact.name}] 对方已主动请求建立联系，但用户尚未接受或拒绝。${channelRule(contact.channel)}`);
    }

    for (const contact of activeContacts) {
        const conversation = store.conversations.find(item => item.contactId === contact.id);
        lines.push(`[联系人｜${contact.name}｜关系：${contact.relationship}｜渠道：${CHANNELS[contact.channel]}]`);
        lines.push(`- 渠道规则: ${channelRule(contact.channel)}`);
        const memories = contact.memories
            .filter(memory => memory.status === 'active')
            .sort((a, b) => b.importance - a.importance || b.updatedAt.localeCompare(a.updatedAt))
            .slice(0, 6);
        if (memories.length) {
            lines.push('- 该角色记得:');
            for (const memory of memories) lines.push(`  - ${memory.summary}`);
        }
        if (conversation?.messages.length) {
            lines.push('- 最近通讯:');
            lines.push(...recentConversationLines(conversation, 6).map(line => `  ${line}`));
        }
    }

    lines.push('</worldline_phone_context>');
    return lines.join('\n');
}

function contactPromptRecord(contact, conversation) {
    return {
        id: contact.id,
        name: contact.name,
        status: contact.status,
        profile: contact.profile,
        relationship: contact.relationship,
        channel: contact.channel,
        channelRule: channelRule(contact.channel),
        memories: contact.memories
            .filter(memory => memory.status === 'active')
            .sort((a, b) => b.importance - a.importance)
            .slice(0, 12)
            .map(memory => ({
                id: memory.id,
                summary: memory.summary,
                kind: memory.kind,
                importance: memory.importance,
            })),
        recentMessages: conversation ? recentConversationLines(conversation, 12) : [],
    };
}

export function buildSyncPrompt({
    store: rawStore,
    settings: rawSettings = {},
    narrative = [],
    userName = '用户',
    characterName = '',
    mode = 'automatic',
} = {}) {
    const store = normalizeStore(rawStore);
    const settings = normalizeSettings(rawSettings);
    const contacts = store.contacts
        .filter(contact => (
            contact.status !== 'declined'
            && (contact.status !== 'candidate' || settings.allowIncomingRequests)
        ))
        .map(contact => contactPromptRecord(
        contact,
        store.conversations.find(item => item.contactId === contact.id),
    ));
    const narrativeLines = (Array.isArray(narrative) ? narrative : [])
        .map(item => ({
            id: Number(item?.id),
            speaker: cleanText(item?.speaker, 80),
            text: cleanText(item?.text, 5000),
        }))
        .filter(item => item.text)
        .slice(-12);

    const system = [
        '你是一个角色通讯状态结算器，不续写小说正文。',
        '根据最新正文、角色资料、已有通讯和角色私有记忆，结算好友请求、角色回复与记忆增量。',
        '只输出符合 JSON Schema 的对象，不要输出解释、Markdown 或思维过程。',
        '硬规则：',
        '1. UI 像手机不代表世界存在现代即时通讯，必须遵守每个联系人的 channelRule。',
        '2. 角色只能使用自己从正文或通讯中合理获知的信息；后台看到不等于角色知道。',
        '3. status=pending 表示用户主动联系角色，只有合理时才能 accepted；否则 pending 或 declined。',
        '4. status=candidate 是隐藏的当前卡角色候选。只有角色确实会主动请求添加用户时，requestStatus 才能返回 incoming；否则必须 unchanged。不得替用户接受该请求。',
        '5. 对用户待同步消息给出符合角色口吻的回复；未实际送达时不要伪造已读或即时回复。',
        '6. memoryAdd 只记录该角色真正会记住的事实、偏好、承诺或关系变化，避免重复已有记忆。',
        '7. 通讯中的承诺和计划不是已完成事实。',
        `8. 主聊天用户称呼是 ${cleanText(userName, 80) || '用户'}；当前卡角色是 ${cleanText(characterName, 80) || '未知'}。`,
        settings.allowProactiveMessages
            ? '9. 已建立联系后，可以在正文明确提供动机时生成一条主动消息；没有自然动机就不要生成。'
            : '9. 禁止主动发消息，只回复用户待同步消息或处理好友请求。',
    ].join('\n');

    const user = JSON.stringify({
        mode,
        latestNarrative: narrativeLines,
        contacts,
        outputNotes: {
            requestStatus: 'incoming | accepted | declined | pending | unchanged',
            replies: '角色实际发出的消息数组；没有则为空数组',
            memoryAdd: '只增加必要的角色私有记忆',
            memorySupersedeIds: '旧记忆被新事实替代时填写其 id',
        },
    }, null, 2);

    return { system, user };
}

export const SYNC_JSON_SCHEMA = Object.freeze({
    name: 'worldline_phone_sync',
    strict: true,
    value: {
        type: 'object',
        additionalProperties: false,
        required: ['updates'],
        properties: {
            updates: {
                type: 'array',
                maxItems: 24,
                items: {
                    type: 'object',
                    additionalProperties: false,
                    required: ['contactId', 'requestStatus', 'relationship', 'replies', 'memoryAdd', 'memorySupersedeIds'],
                    properties: {
                        contactId: { type: 'string' },
                        requestStatus: { type: 'string', enum: ['incoming', 'accepted', 'declined', 'pending', 'unchanged'] },
                        relationship: { type: 'string' },
                        replies: {
                            type: 'array',
                            maxItems: 4,
                            items: {
                                type: 'object',
                                additionalProperties: false,
                                required: ['text'],
                                properties: { text: { type: 'string' } },
                            },
                        },
                        memoryAdd: {
                            type: 'array',
                            maxItems: 8,
                            items: {
                                type: 'object',
                                additionalProperties: false,
                                required: ['summary', 'kind', 'importance'],
                                properties: {
                                    summary: { type: 'string' },
                                    kind: { type: 'string', enum: [...MEMORY_KINDS] },
                                    importance: { type: 'integer', minimum: 1, maximum: 5 },
                                },
                            },
                        },
                        memorySupersedeIds: {
                            type: 'array',
                            maxItems: 12,
                            items: { type: 'string' },
                        },
                    },
                },
            },
        },
    },
});

function extractJsonObject(value) {
    if (value && typeof value === 'object') return value;
    const text = cleanText(value, 200000)
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '');
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('模型没有返回 JSON 对象');
    return JSON.parse(text.slice(start, end + 1));
}

export function parseSyncResult(value) {
    const parsed = extractJsonObject(value);
    if (!Array.isArray(parsed.updates)) throw new Error('同步结果缺少 updates 数组');
    return {
        updates: parsed.updates.slice(0, 24).map(item => ({
            contactId: cleanText(item?.contactId, 100),
            requestStatus: ['incoming', 'accepted', 'declined', 'pending', 'unchanged'].includes(item?.requestStatus)
                ? item.requestStatus
                : 'unchanged',
            relationship: cleanText(item?.relationship, 240),
            replies: Array.isArray(item?.replies)
                ? item.replies.slice(0, 4).map(reply => ({ text: cleanText(reply?.text, 1200) })).filter(reply => reply.text)
                : [],
            memoryAdd: Array.isArray(item?.memoryAdd)
                ? item.memoryAdd.slice(0, 8).map(memory => ({
                    summary: cleanText(memory?.summary, 420),
                    kind: MEMORY_KINDS.has(memory?.kind) ? memory.kind : 'narrative',
                    importance: numberInRange(memory?.importance, 1, 5, 3),
                })).filter(memory => memory.summary)
                : [],
            memorySupersedeIds: Array.isArray(item?.memorySupersedeIds)
                ? item.memorySupersedeIds.map(id => cleanText(id, 100)).filter(Boolean).slice(0, 12)
                : [],
        })).filter(item => item.contactId),
    };
}

export function applySyncResult(rawStore, rawResult, {
    settings: rawSettings = {},
    sourceMessageId = null,
} = {}) {
    const store = normalizeStore(rawStore);
    const settings = normalizeSettings(rawSettings);
    const result = parseSyncResult(rawResult);
    const now = new Date().toISOString();

    for (const update of result.updates) {
        const contact = store.contacts.find(item => item.id === update.contactId);
        if (!contact) continue;
        const conversation = store.conversations.find(item => item.contactId === contact.id);

        const becameIncoming = contact.status === 'candidate' && update.requestStatus === 'incoming';
        if (becameIncoming) {
            contact.status = 'incoming';
            contact.requestDirection = 'incoming';
        } else if (contact.status === 'pending' && ['accepted', 'declined', 'pending'].includes(update.requestStatus)) {
            contact.status = update.requestStatus;
            if (update.requestStatus === 'accepted') contact.acceptedAt = now;
        }
        if (update.relationship) contact.relationship = update.relationship;

        if (conversation) {
            for (const message of conversation.messages) {
                if (message.sender === 'system' && message.status === 'pending') message.status = 'sent';
            }
        }

        if (conversation && becameIncoming) {
            const requestMessages = update.replies.length ? update.replies : [{ text: `${contact.name}请求与你建立联系。` }];
            for (const reply of requestMessages) {
                conversation.messages.push({
                    id: makeId('message'),
                    sender: 'contact',
                    text: reply.text,
                    status: 'sent',
                    source: 'sync',
                    createdAt: now,
                });
            }
            conversation.updatedAt = now;
        } else if (conversation && contact.status === 'accepted') {
            for (const reply of update.replies) {
                conversation.messages.push({
                    id: makeId('message'),
                    sender: 'contact',
                    text: reply.text,
                    status: 'sent',
                    source: 'sync',
                    createdAt: now,
                });
            }
            for (const message of conversation.messages) {
                if (message.sender === 'user' && message.status === 'pending') message.status = 'sent';
            }
            conversation.messages = conversation.messages.slice(-settings.maxMessagesPerConversation);
            conversation.updatedAt = now;
        }

        const superseded = new Set(update.memorySupersedeIds);
        for (const memory of contact.memories) {
            if (superseded.has(memory.id)) memory.status = 'superseded';
        }
        for (const addition of update.memoryAdd) {
            const duplicate = contact.memories.find(memory => (
                memory.status === 'active'
                && memory.summary.toLocaleLowerCase() === addition.summary.toLocaleLowerCase()
            ));
            if (duplicate) {
                duplicate.importance = Math.max(duplicate.importance, addition.importance);
                duplicate.updatedAt = now;
                continue;
            }
            contact.memories.push(normalizeMemory({
                ...addition,
                sourceMessageId,
                updatedAt: now,
            }));
        }
        contact.memories = contact.memories
            .sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active') || b.updatedAt.localeCompare(a.updatedAt))
            .slice(0, settings.maxMemoriesPerContact);
        contact.updatedAt = now;
    }

    store.pendingNarrativeIds = [];
    if (Number.isInteger(Number(sourceMessageId))) store.lastProcessedMessageId = Number(sourceMessageId);
    store.sync = {
        phase: 'idle',
        message: '通讯与角色记忆已同步',
        lastError: '',
        lastRunAt: now,
    };
    return bump(store);
}

export function updateSyncState(rawStore, patch = {}) {
    const store = normalizeStore(rawStore);
    store.sync = {
        ...store.sync,
        ...patch,
        phase: ['idle', 'pending', 'running', 'error'].includes(patch.phase) ? patch.phase : store.sync.phase,
        message: cleanText(patch.message ?? store.sync.message, 240),
        lastError: cleanText(patch.lastError ?? store.sync.lastError, 500),
        lastRunAt: patch.lastRunAt ? isoDate(patch.lastRunAt) : store.sync.lastRunAt,
    };
    return bump(store);
}

export function contactStatusLabel(status) {
    return {
        candidate: '等待合适时机',
        pending: '待回应',
        incoming: '请求添加你',
        accepted: '已建立联系',
        declined: '未建立联系',
    }[status] || '未知';
}

export function memoryKindLabel(kind) {
    return {
        conversation: '通讯',
        narrative: '正文',
        relationship: '关系',
        promise: '约定',
        preference: '偏好',
    }[kind] || '记忆';
}
