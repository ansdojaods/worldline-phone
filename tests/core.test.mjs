import test from 'node:test';
import assert from 'node:assert/strict';
import {
    addContact,
    appendUserMessage,
    applySyncResult,
    buildCommunicationInjection,
    buildSyncPrompt,
    createStore,
    deleteMemory,
    hasPendingWork,
    markNarrativePending,
    normalizeStore,
    parseSyncResult,
} from '../core.js';

test('normalization creates a conversation for each contact', () => {
    const store = normalizeStore({ contacts: [{ id: 'a', name: '林澄' }] });
    assert.equal(store.contacts.length, 1);
    assert.equal(store.conversations[0].contactId, 'a');
});

test('contact request and phone message stay pending until sync applies', () => {
    let store = createStore();
    const added = addContact(store, { name: '林澄', profile: '谨慎、记性很好' });
    store = added.store;
    assert.equal(store.contacts[0].status, 'pending');
    assert.equal(hasPendingWork(store), true);

    store = applySyncResult(store, {
        updates: [{
            contactId: store.contacts[0].id,
            requestStatus: 'accepted',
            relationship: '刚认识的朋友',
            replies: [{ text: '你好。' }],
            memoryAdd: [{ summary: '对方主动发来联系请求。', kind: 'relationship', importance: 4 }],
            memorySupersedeIds: [],
        }],
    });
    store = appendUserMessage(store, added.contact.id, '今天过得怎么样？');
    assert.equal(store.conversations[0].messages.at(-1).status, 'pending');
    store = applySyncResult(store, {
        updates: [{
            contactId: added.contact.id,
            requestStatus: 'unchanged',
            relationship: '熟悉的朋友',
            replies: [{ text: '还不错。' }],
            memoryAdd: [{ summary: '用户问过今天过得怎么样。', kind: 'conversation', importance: 2 }],
            memorySupersedeIds: [],
        }],
    });
    assert.equal(store.conversations[0].messages.at(-1).sender, 'contact');
    assert.equal(store.conversations[0].messages.find(item => item.text === '今天过得怎么样？').status, 'sent');
    assert.equal(store.contacts[0].memories.length, 2);
});

test('injection preserves communication knowledge boundaries', () => {
    let store = addContact(createStore(), { name: '林澄', profile: '喜欢安静' }).store;
    store = applySyncResult(store, {
        updates: [{
            contactId: store.contacts[0].id,
            requestStatus: 'accepted',
            relationship: '朋友',
            replies: [],
            memoryAdd: [{ summary: '她知道用户喜欢河边散步。', kind: 'preference', importance: 4 }],
            memorySupersedeIds: [],
        }],
    });
    const injection = buildCommunicationInjection(store);
    assert.match(injection, /worldline_phone_context/);
    assert.match(injection, /她知道用户喜欢河边散步/);
    assert.match(injection, /不自动成为已发生的客观事实/);
});

test('sync prompt carries pending narrative and contact memory', () => {
    let store = addContact(createStore(), { name: '林澄', profile: '谨慎' }).store;
    store = markNarrativePending(store, 12);
    const prompt = buildSyncPrompt({
        store,
        narrative: [{ id: 12, speaker: '林澄', text: '我晚点再回你。' }],
    });
    assert.match(prompt.system, /JSON Schema/);
    assert.match(prompt.user, /晚点再回你/);
    assert.match(prompt.user, /谨慎/);
});

test('parser rejects malformed output and accepts fenced JSON', () => {
    assert.throws(() => parseSyncResult('not json'), /JSON/);
    const result = parseSyncResult('```json\n{"updates": []}\n```');
    assert.deepEqual(result, { updates: [] });
});

test('memory deletion is scoped to one contact', () => {
    let store = addContact(createStore(), { name: '林澄' }).store;
    store = applySyncResult(store, {
        updates: [{
            contactId: store.contacts[0].id,
            requestStatus: 'accepted',
            relationship: '',
            replies: [],
            memoryAdd: [{ summary: '只属于林澄的记忆。', kind: 'narrative', importance: 3 }],
            memorySupersedeIds: [],
        }],
    });
    const id = store.contacts[0].memories[0].id;
    const next = deleteMemory(store, store.contacts[0].id, id);
    assert.equal(next.contacts[0].memories.length, 0);
});

test('declined contact request does not remain pending forever', () => {
    let store = addContact(createStore(), { name: '林澄' }).store;
    store = applySyncResult(store, {
        updates: [{
            contactId: store.contacts[0].id,
            requestStatus: 'declined',
            relationship: '不愿建立联系',
            replies: [],
            memoryAdd: [],
            memorySupersedeIds: [],
        }],
    });
    assert.equal(store.contacts[0].status, 'declined');
    assert.equal(store.conversations[0].messages[0].status, 'sent');
    assert.equal(hasPendingWork(store), false);
});

test('an empty phone has no pending model work', () => {
    assert.equal(hasPendingWork(createStore()), false);
});
