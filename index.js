import {
    CHANNELS,
    DEFAULT_SETTINGS,
    EXTENSION_ID,
    STORE_KEY,
    SYNC_JSON_SCHEMA,
    addContact,
    appendUserMessage,
    applySyncResult,
    buildCommunicationInjection,
    buildSyncPrompt,
    cleanText,
    contactStatusLabel,
    createStore,
    deleteMemory,
    ensureIncomingCandidate,
    hasPendingWork,
    markNarrativePending,
    memoryKindLabel,
    normalizeSettings,
    normalizeStore,
    parseSyncResult,
    resolveIncomingRequest,
    updateSyncState,
} from './core.js';

const PROMPT_KEY = 'worldline_phone_context';
const ROOT_ID = 'worldline-phone-root';

const runtime = {
    initialized: false,
    root: null,
    activeTab: 'chats',
    activeContactId: null,
    memoryContactId: null,
    isOpen: false,
    epoch: 0,
    syncPromise: null,
    syncQueued: false,
    autoTimer: null,
    disposers: [],
    transientStore: createStore(),
};

function getContext() {
    try {
        return globalThis.SillyTavern?.getContext?.()
            || globalThis.__WORLDLINE_PHONE_PREVIEW_CONTEXT__
            || null;
    } catch (error) {
        console.warn('[世界通讯] 无法读取 SillyTavern 上下文', error);
        return null;
    }
}

function currentCharacterInput(context = getContext()) {
    const name = cleanText(context?.name2, 80);
    const character = context?.characters?.[context?.characterId]
        || context?.characters?.find?.(item => cleanText(item?.name, 80) === name)
        || null;
    return {
        name,
        profile: cleanText(character?.description, 800),
        relationship: '当前主聊天角色',
        channel: 'automatic',
    };
}

function notify(message, tone = 'info') {
    const text = cleanText(message, 500);
    if (!text) return;
    const toast = globalThis.toastr?.[tone] || globalThis.toastr?.info;
    if (typeof toast === 'function') toast(text, '世界通讯');
    const live = runtime.root?.querySelector('[data-role="live-status"]');
    if (live) live.textContent = text;
}

function getSettings() {
    const context = getContext();
    if (!context?.extensionSettings) return normalizeSettings();
    const normalized = normalizeSettings(context.extensionSettings[EXTENSION_ID] || {});
    context.extensionSettings[EXTENSION_ID] = normalized;
    return normalized;
}

function saveSettings(patch = {}) {
    const context = getContext();
    const next = normalizeSettings({ ...getSettings(), ...patch });
    if (context?.extensionSettings) {
        context.extensionSettings[EXTENSION_ID] = next;
        context.saveSettingsDebounced?.();
    }
    refreshInjection();
    render();
    return next;
}

function hasChatContext(context = getContext()) {
    return Boolean(context?.chatMetadata && Array.isArray(context?.chat));
}

function getStore() {
    const context = getContext();
    if (!hasChatContext(context)) {
        runtime.transientStore = normalizeStore(runtime.transientStore);
        return runtime.transientStore;
    }
    if (!context.chatMetadata[STORE_KEY]) {
        context.chatMetadata[STORE_KEY] = createStore();
        context.saveMetadataDebounced?.();
    }
    const store = normalizeStore(context.chatMetadata[STORE_KEY]);
    context.chatMetadata[STORE_KEY] = store;
    return store;
}

function saveStore(store, { immediate = false } = {}) {
    const normalized = normalizeStore(store);
    const context = getContext();
    if (!hasChatContext(context)) {
        runtime.transientStore = normalized;
    } else {
        context.chatMetadata[STORE_KEY] = normalized;
        if (immediate && typeof context.saveMetadata === 'function') {
            void context.saveMetadata();
        } else {
            context.saveMetadataDebounced?.();
        }
    }
    refreshInjection(normalized);
    render(normalized);
    return normalized;
}

function currentChatToken() {
    const context = getContext();
    const id = typeof context?.getCurrentChatId === 'function'
        ? context.getCurrentChatId()
        : (context?.chatId || context?.groupId || context?.characterId || context?.name2 || 'no-chat');
    return `${String(id)}:${runtime.epoch}`;
}

function refreshInjection(storeOverride = null) {
    const context = getContext();
    if (typeof context?.setExtensionPrompt !== 'function') return;
    const settings = getSettings();
    const text = buildCommunicationInjection(storeOverride || getStore(), settings);
    context.setExtensionPrompt(PROMPT_KEY, text, 1, settings.injectionDepth, false, 0);
}

function clearInjection() {
    const context = getContext();
    context?.setExtensionPrompt?.(PROMPT_KEY, '', 1, 0, false, 0);
}

function messageSpeaker(message, context) {
    if (message?.is_user) return context?.name1 || '用户';
    if (message?.is_system) return '系统';
    return message?.name || context?.name2 || '角色';
}

function collectNarrative(store, { force = false } = {}) {
    const context = getContext();
    const chat = Array.isArray(context?.chat) ? context.chat : [];
    let ids = [...store.pendingNarrativeIds];
    if (force && !ids.length) {
        ids = chat.map((_, index) => index).slice(-8);
    }
    return ids
        .map(id => ({ id, message: chat[id] }))
        .filter(({ message }) => message && !message.is_system)
        .map(({ id, message }) => ({
            id,
            speaker: messageSpeaker(message, context),
            text: message.mes || message.swipes?.[message.swipe_id] || '',
        }));
}

function latestNarrativeId(store, narrative) {
    const ids = narrative.map(item => Number(item.id)).filter(Number.isInteger);
    if (ids.length) return Math.max(...ids);
    return store.lastProcessedMessageId;
}

async function requestSync(prompt, settings) {
    const context = getContext();
    if (typeof context?.generateRaw === 'function') {
        return context.generateRaw({
            prompt: [
                { role: 'system', content: prompt.system },
                { role: 'user', content: prompt.user },
            ],
            responseLength: settings.responseLength,
            trimNames: false,
            jsonSchema: SYNC_JSON_SCHEMA,
        });
    }
    if (typeof context?.generateQuietPrompt === 'function') {
        return context.generateQuietPrompt({
            quietPrompt: `${prompt.system}\n\n${prompt.user}`,
            skipWIAN: true,
            responseLength: settings.responseLength,
            removeReasoning: true,
        });
    }
    throw new Error('当前 SillyTavern 没有可用的后台生成接口');
}

async function runSync({ force = false, reason = 'manual' } = {}) {
    if (runtime.syncPromise) {
        runtime.syncQueued = true;
        return runtime.syncPromise;
    }

    const settings = getSettings();
    if (!settings.enabled) {
        notify('扩展已暂停，请先在设置中启用');
        return null;
    }
    const store = getStore();
    if (!force && !hasPendingWork(store, settings)) return null;
    const narrative = collectNarrative(store, { force });
    if (!narrative.length && !hasPendingWork(store, settings)) {
        notify('当前没有待同步的正文、好友请求或消息');
        return null;
    }

    const context = getContext();
    const token = currentChatToken();
    const sourceMessageId = latestNarrativeId(store, narrative);
    const prompt = buildSyncPrompt({
        store,
        settings,
        narrative,
        userName: context?.name1 || '用户',
        characterName: context?.name2 || '',
        mode: reason,
    });

    saveStore(updateSyncState(store, {
        phase: 'running',
        message: reason === 'automatic' ? '正文完成，正在同步通讯与记忆' : '正在立即同步通讯与记忆',
        lastError: '',
    }));

    runtime.syncPromise = (async () => {
        try {
            const rawResult = await requestSync(prompt, settings);
            const result = parseSyncResult(rawResult);
            if (currentChatToken() !== token) return null;
            const applied = applySyncResult(getStore(), result, {
                settings,
                sourceMessageId,
            });
            saveStore(applied, { immediate: true });
            notify('通讯与角色记忆已同步', 'success');
            return applied;
        } catch (error) {
            if (currentChatToken() !== token) return null;
            const failed = updateSyncState(getStore(), {
                phase: 'error',
                message: '同步失败，待办内容已保留',
                lastError: cleanText(error?.message || error, 500),
            });
            saveStore(failed);
            notify(`同步失败：${failed.sync.lastError}`, 'error');
            console.error('[世界通讯] 同步失败', error);
            return null;
        } finally {
            runtime.syncPromise = null;
            if (runtime.syncQueued) {
                runtime.syncQueued = false;
                queueAutomaticSync(250);
            }
        }
    })();

    return runtime.syncPromise;
}

function queueAutomaticSync(delay = 650) {
    clearTimeout(runtime.autoTimer);
    runtime.autoTimer = setTimeout(() => {
        runtime.autoTimer = null;
        const settings = getSettings();
        if (settings.enabled && settings.autoSync) void runSync({ reason: 'automatic' });
    }, delay);
}

function onMessageReceived(messageId, source) {
    if (['quiet', 'extension'].includes(String(source || '').toLowerCase())) return;
    const context = getContext();
    const message = context?.chat?.[Number(messageId)];
    if (!message || message.is_user || message.is_system) return;
    const settings = getSettings();
    if (!settings.enabled) return;
    let store = getStore();
    if (settings.allowIncomingRequests) {
        store = ensureIncomingCandidate(store, currentCharacterInput(context)).store;
    }
    const syncableStatuses = settings.allowIncomingRequests
        ? ['candidate', 'pending', 'accepted']
        : ['pending', 'accepted'];
    if (!store.contacts.some(contact => syncableStatuses.includes(contact.status))) return;
    saveStore(markNarrativePending(store, Number(messageId)));
    if (settings.autoSync) queueAutomaticSync();
}

function onGenerationStarted(_type, _options, dryRun) {
    if (dryRun) return;
    refreshInjection();
}

function onChatChanged() {
    runtime.epoch += 1;
    runtime.activeContactId = null;
    runtime.memoryContactId = null;
    runtime.syncQueued = false;
    clearTimeout(runtime.autoTimer);
    runtime.autoTimer = null;
    refreshInjection();
    render();
}

function registerEvents() {
    const context = getContext();
    const source = context?.eventSource;
    const events = context?.eventTypes || context?.event_types;
    if (!source || !events) return;
    const on = (key, handler) => {
        if (!events[key]) return;
        source.on(events[key], handler);
        runtime.disposers.push(() => {
            if (typeof source.removeListener === 'function') source.removeListener(events[key], handler);
            else source.off?.(events[key], handler);
        });
    };
    on('MESSAGE_RECEIVED', onMessageReceived);
    on('GENERATION_STARTED', onGenerationStarted);
    on('CHAT_CHANGED', onChatChanged);
    on('CHAT_LOADED', onChatChanged);
}

function element(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

function iconButton(action, icon, label, className = '') {
    const button = element('button', `worldline-icon-button ${className}`.trim());
    button.type = 'button';
    button.dataset.action = action;
    button.title = label;
    button.setAttribute('aria-label', label);
    const iconNode = element('i', `fa-solid ${icon}`);
    iconNode.setAttribute('aria-hidden', 'true');
    button.append(iconNode);
    return button;
}

function createStaticUi() {
    const root = element('div');
    root.id = ROOT_ID;
    root.innerHTML = `
        <button class="worldline-launcher" type="button" data-action="toggle-phone" aria-label="打开世界通讯" title="打开世界通讯">
            <i class="fa-solid fa-mobile-screen-button" aria-hidden="true"></i>
            <span class="worldline-launcher-badge" data-role="pending-badge" hidden></span>
        </button>
        <section class="worldline-phone" data-role="phone" aria-label="世界通讯小手机" hidden>
            <header class="worldline-statusbar">
                <span data-role="clock">09:41</span>
                <strong>世界通讯</strong>
                <button class="worldline-icon-button" type="button" data-action="close-phone" aria-label="关闭手机" title="关闭">
                    <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
            </header>
            <div class="worldline-syncbar" role="status">
                <span class="worldline-sync-dot" data-role="sync-dot"></span>
                <span data-role="sync-message">等待正文或手机消息</span>
                <button type="button" class="worldline-sync-button" data-action="sync-now" title="不等待下一段正文，立即处理待办">
                    <i class="fa-solid fa-rotate" aria-hidden="true"></i>
                    <span>立即同步</span>
                </button>
            </div>
            <main class="worldline-screen">
                <section data-view="chats" aria-label="聊天"></section>
                <section data-view="contacts" aria-label="联系人" hidden></section>
                <section data-view="memories" aria-label="角色记忆" hidden></section>
                <section data-view="settings" aria-label="设置" hidden></section>
            </main>
            <nav class="worldline-tabbar" aria-label="手机功能">
                <button type="button" data-action="set-tab" data-tab="chats"><i class="fa-solid fa-comment" aria-hidden="true"></i><span>聊天</span></button>
                <button type="button" data-action="set-tab" data-tab="contacts"><i class="fa-solid fa-address-book" aria-hidden="true"></i><span>联系人</span></button>
                <button type="button" data-action="set-tab" data-tab="memories"><i class="fa-solid fa-brain" aria-hidden="true"></i><span>记忆</span></button>
                <button type="button" data-action="set-tab" data-tab="settings"><i class="fa-solid fa-gear" aria-hidden="true"></i><span>设置</span></button>
            </nav>
        </section>
        <span class="worldline-sr-only" data-role="live-status" aria-live="polite"></span>
    `;
    document.body.append(root);
    runtime.root = root;

    root.addEventListener('click', handleClick);
    root.addEventListener('submit', handleSubmit);
    root.addEventListener('change', handleChange);
    const keyHandler = event => {
        if (event.key === 'Escape' && runtime.isOpen) closePhone();
    };
    document.addEventListener('keydown', keyHandler);
    runtime.disposers.push(() => document.removeEventListener('keydown', keyHandler));
}

function initials(name) {
    const value = cleanText(name, 80);
    return value ? [...value].slice(0, 2).join('') : '?';
}

function sortedContacts(store) {
    return store.contacts
        .filter(contact => contact.status !== 'candidate')
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function conversationFor(store, contactId) {
    return store.conversations.find(item => item.contactId === contactId) || null;
}

function contactRow(contact, conversation, { action = 'open-chat' } = {}) {
    const button = element('button', 'worldline-contact-row');
    button.type = 'button';
    button.dataset.action = action;
    button.dataset.contactId = contact.id;

    const avatar = element('span', 'worldline-avatar', initials(contact.name));
    avatar.setAttribute('aria-hidden', 'true');
    const body = element('span', 'worldline-contact-copy');
    body.append(element('strong', '', contact.name));
    const latest = conversation?.messages.at(-1)?.text || contact.relationship;
    body.append(element('small', '', cleanText(latest, 100)));
    const meta = element('span', `worldline-status worldline-status-${contact.status}`, contactStatusLabel(contact.status));
    button.append(avatar, body, meta);
    return button;
}

function renderEmpty(container, title, detail) {
    const empty = element('div', 'worldline-empty');
    const icon = element('i', 'fa-regular fa-message');
    icon.setAttribute('aria-hidden', 'true');
    empty.append(icon, element('strong', '', title), element('p', '', detail));
    container.append(empty);
}

function renderChats(store) {
    const view = runtime.root.querySelector('[data-view="chats"]');
    view.replaceChildren();
    const contact = store.contacts.find(item => item.id === runtime.activeContactId);
    if (contact) {
        renderConversation(view, store, contact);
        return;
    }

    const header = element('header', 'worldline-view-header');
    const title = element('div');
    title.append(element('h2', '', '聊天'), element('p', '', '角色回复会在正文结束后结算'));
    header.append(title, iconButton('sync-now', 'fa-rotate', '立即同步'));
    view.append(header);

    const list = element('div', 'worldline-list');
    const contacts = sortedContacts(store);
    if (!contacts.length) {
        renderEmpty(list, '还没有联系人', '你可以主动添加；角色也可能在正文结束后向你发出请求。');
    } else {
        for (const item of contacts) list.append(contactRow(item, conversationFor(store, item.id)));
    }
    view.append(list);
}

function renderConversation(view, store, contact) {
    const conversation = conversationFor(store, contact.id);
    const header = element('header', 'worldline-chat-header');
    const back = iconButton('back-to-chats', 'fa-arrow-left', '返回聊天列表');
    const avatar = element('span', 'worldline-avatar worldline-avatar-small', initials(contact.name));
    const title = element('div', 'worldline-chat-title');
    title.append(element('h2', '', contact.name), element('p', '', `${contactStatusLabel(contact.status)} · ${CHANNELS[contact.channel]}`));
    header.append(back, avatar, title, iconButton('sync-now', 'fa-rotate', '立即同步'));
    view.append(header);

    if (contact.status === 'incoming') {
        const request = element('aside', 'worldline-incoming-request');
        request.setAttribute('aria-label', `${contact.name}的联系请求`);
        const copy = element('div');
        copy.append(
            element('strong', '', `${contact.name}想与你建立联系`),
            element('p', '', '请求由角色在正文结束后主动发出，由你决定是否接受。'),
        );
        const actions = element('div', 'worldline-request-actions');
        const decline = element('button', 'worldline-secondary-button', '拒绝');
        decline.type = 'button';
        decline.dataset.action = 'decline-incoming';
        decline.dataset.contactId = contact.id;
        const accept = element('button', 'worldline-primary-button', '接受');
        accept.type = 'button';
        accept.dataset.action = 'accept-incoming';
        accept.dataset.contactId = contact.id;
        actions.append(decline, accept);
        request.append(copy, actions);
        view.append(request);
    }

    const messages = element('div', 'worldline-messages');
    if (!conversation?.messages.length) {
        renderEmpty(messages, '还没有消息', '发送内容后，角色会在正文结束后回复。');
    } else {
        for (const message of conversation.messages) {
            const row = element('div', `worldline-message-row worldline-message-${message.sender}`);
            const bubble = element('div', 'worldline-bubble');
            bubble.append(element('p', '', message.text));
            const meta = message.status === 'pending' ? '等待同步' : formatShortTime(message.createdAt);
            bubble.append(element('small', '', meta));
            row.append(bubble);
            messages.append(row);
        }
    }
    view.append(messages);

    const form = element('form', 'worldline-composer');
    form.dataset.form = 'message';
    const input = element('textarea');
    input.name = 'message';
    input.rows = 1;
    input.maxLength = 1200;
    input.placeholder = {
        accepted: '写消息…',
        incoming: '请先接受或拒绝联系请求',
        declined: '未建立联系',
        pending: '等待对方接受联系请求',
    }[contact.status] || '暂时无法发送消息';
    input.disabled = contact.status !== 'accepted';
    input.setAttribute('aria-label', `给${contact.name}发消息`);
    const send = iconButton('submit-message', 'fa-paper-plane', '发送消息', 'worldline-send-button');
    send.type = 'submit';
    send.disabled = contact.status !== 'accepted';
    form.append(input, send);
    view.append(form);
    requestAnimationFrame(() => { messages.scrollTop = messages.scrollHeight; });
}

function renderContacts(store) {
    const view = runtime.root.querySelector('[data-view="contacts"]');
    view.replaceChildren();
    const header = element('header', 'worldline-view-header');
    const title = element('div');
    title.append(element('h2', '', '联系人'), element('p', '', '添加请求会在正文结束后由角色回应'));
    header.append(title);
    view.append(header);

    const quick = element('button', 'worldline-primary-button');
    quick.type = 'button';
    quick.dataset.action = 'add-current-character';
    quick.innerHTML = '<i class="fa-solid fa-user-plus" aria-hidden="true"></i><span>添加当前角色</span>';
    view.append(quick);

    const form = element('form', 'worldline-contact-form');
    form.dataset.form = 'contact';
    form.innerHTML = `
        <label>名称<input name="name" maxlength="80" required placeholder="角色名称"></label>
        <label>联系方式 / 称呼<input name="handle" maxlength="80" placeholder="账号、信使、频道或别名"></label>
        <label>角色资料<textarea name="profile" maxlength="800" rows="3" placeholder="身份、性格、说话方式与知识边界"></textarea></label>
        <label>当前关系<input name="relationship" maxlength="240" placeholder="例如：刚认识的同事"></label>
        <label>通讯生态<select name="channel">${Object.entries(CHANNELS).map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select></label>
        <button type="submit" class="worldline-primary-button"><i class="fa-solid fa-plus" aria-hidden="true"></i><span>发送联系请求</span></button>
    `;
    view.append(form);

    const list = element('div', 'worldline-list worldline-contact-manager-list');
    for (const contact of sortedContacts(store)) list.append(contactRow(contact, conversationFor(store, contact.id)));
    view.append(list);
}

function renderMemories(store) {
    const view = runtime.root.querySelector('[data-view="memories"]');
    view.replaceChildren();
    const header = element('header', 'worldline-view-header');
    const title = element('div');
    title.append(element('h2', '', '角色记忆'), element('p', '', '记忆按角色隔离，只保存对方合理获知的内容'));
    header.append(title);
    view.append(header);

    const accepted = store.contacts.filter(contact => contact.status === 'accepted');
    if (!runtime.memoryContactId || !accepted.some(contact => contact.id === runtime.memoryContactId)) {
        runtime.memoryContactId = accepted[0]?.id || null;
    }
    if (!accepted.length) {
        renderEmpty(view, '暂无角色记忆', '建立联系人并完成一次同步后，这里会出现记忆。');
        return;
    }

    const label = element('label', 'worldline-field');
    label.append(element('span', '', '选择角色'));
    const select = element('select');
    select.dataset.action = 'select-memory-contact';
    for (const contact of accepted) {
        const option = element('option', '', contact.name);
        option.value = contact.id;
        option.selected = contact.id === runtime.memoryContactId;
        select.append(option);
    }
    label.append(select);
    view.append(label);

    const contact = accepted.find(item => item.id === runtime.memoryContactId);
    const activeMemories = contact.memories.filter(memory => memory.status === 'active');
    const list = element('div', 'worldline-memory-list');
    if (!activeMemories.length) {
        renderEmpty(list, '还没有形成长期记忆', '通讯或正文中出现重要信息后会自动沉淀。');
    } else {
        for (const memory of activeMemories.sort((a, b) => b.importance - a.importance || b.updatedAt.localeCompare(a.updatedAt))) {
            const item = element('article', 'worldline-memory-item');
            const copy = element('div');
            const meta = element('div', 'worldline-memory-meta');
            meta.append(element('span', '', memoryKindLabel(memory.kind)), element('span', '', `重要度 ${memory.importance}/5`));
            copy.append(meta, element('p', '', memory.summary));
            const remove = iconButton('delete-memory', 'fa-trash', '删除这条记忆');
            remove.dataset.contactId = contact.id;
            remove.dataset.memoryId = memory.id;
            item.append(copy, remove);
            list.append(item);
        }
    }
    view.append(list);
}

function renderSettings() {
    const view = runtime.root.querySelector('[data-view="settings"]');
    const settings = getSettings();
    view.replaceChildren();
    const header = element('header', 'worldline-view-header');
    const title = element('div');
    title.append(element('h2', '', '设置'), element('p', '', '控制同步节奏和正文可见范围'));
    header.append(title);
    view.append(header);

    const form = element('form', 'worldline-settings');
    form.dataset.form = 'settings';
    form.innerHTML = `
        <label class="worldline-toggle-row"><span><strong>启用扩展</strong><small>保留数据但暂停注入与同步</small></span><input type="checkbox" name="enabled" ${settings.enabled ? 'checked' : ''}></label>
        <label class="worldline-toggle-row"><span><strong>正文后自动同步</strong><small>每段 AI 正文完成后处理好友、回复与记忆</small></span><input type="checkbox" name="autoSync" ${settings.autoSync ? 'checked' : ''}></label>
        <label class="worldline-toggle-row"><span><strong>允许角色主动加好友</strong><small>当前卡角色只在关系与通讯渠道合理时发出请求</small></span><input type="checkbox" name="allowIncomingRequests" ${settings.allowIncomingRequests ? 'checked' : ''}></label>
        <label class="worldline-toggle-row"><span><strong>允许角色主动消息</strong><small>只有正文提供自然动机时才可主动联系</small></span><input type="checkbox" name="allowProactiveMessages" ${settings.allowProactiveMessages ? 'checked' : ''}></label>
        <label class="worldline-toggle-row"><span><strong>注入正文</strong><small>把相关通讯与角色私有记忆交给主生成</small></span><input type="checkbox" name="injectionEnabled" ${settings.injectionEnabled ? 'checked' : ''}></label>
        <label class="worldline-field"><span>注入深度</span><input type="number" name="injectionDepth" min="0" max="8" value="${settings.injectionDepth}"></label>
        <label class="worldline-field"><span>后台回复 Token 上限</span><input type="number" name="responseLength" min="600" max="6000" step="100" value="${settings.responseLength}"></label>
    `;
    const note = element('p', 'worldline-settings-note', '数据保存在当前聊天的 metadata 中，不跨聊天共享；API Key 不会写入插件数据。');
    view.append(form, note);
}

function formatShortTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(date);
}

function renderStatus(store) {
    const sync = store.sync;
    const message = runtime.root.querySelector('[data-role="sync-message"]');
    const dot = runtime.root.querySelector('[data-role="sync-dot"]');
    const button = runtime.root.querySelector('.worldline-sync-button');
    if (message) message.textContent = sync.message;
    if (dot) dot.dataset.phase = sync.phase;
    if (button) button.disabled = sync.phase === 'running';

    const pendingCount = store.contacts.filter(contact => ['pending', 'incoming'].includes(contact.status)).length
        + store.conversations.reduce((count, conversation) => count + conversation.messages.filter(item => item.status === 'pending').length, 0)
        + store.pendingNarrativeIds.length;
    const badge = runtime.root.querySelector('[data-role="pending-badge"]');
    if (badge) {
        badge.hidden = pendingCount === 0;
        badge.textContent = pendingCount > 9 ? '9+' : String(pendingCount);
    }
}

function render(storeOverride = null) {
    if (!runtime.root) return;
    const store = normalizeStore(storeOverride || getStore());
    const phone = runtime.root.querySelector('[data-role="phone"]');
    const launcher = runtime.root.querySelector('.worldline-launcher');
    phone.hidden = !runtime.isOpen;
    launcher.setAttribute('aria-expanded', String(runtime.isOpen));

    for (const view of runtime.root.querySelectorAll('[data-view]')) {
        view.hidden = view.dataset.view !== runtime.activeTab;
    }
    for (const tab of runtime.root.querySelectorAll('[data-action="set-tab"]')) {
        const active = tab.dataset.tab === runtime.activeTab;
        tab.classList.toggle('is-active', active);
        tab.setAttribute('aria-current', active ? 'page' : 'false');
    }
    renderChats(store);
    renderContacts(store);
    renderMemories(store);
    renderSettings();
    renderStatus(store);
    const clock = runtime.root.querySelector('[data-role="clock"]');
    if (clock) clock.textContent = formatShortTime(new Date());
}

function openPhone() {
    runtime.isOpen = true;
    render();
    requestAnimationFrame(() => runtime.root?.querySelector('[data-role="phone"] button:not([disabled])')?.focus());
}

function closePhone() {
    runtime.isOpen = false;
    render();
    runtime.root?.querySelector('.worldline-launcher')?.focus();
}

function handleClick(event) {
    const target = event.target.closest('[data-action]');
    if (!target || !runtime.root.contains(target)) return;
    const action = target.dataset.action;
    if (action === 'toggle-phone') runtime.isOpen ? closePhone() : openPhone();
    if (action === 'close-phone') closePhone();
    if (action === 'sync-now') void runSync({ force: true, reason: 'manual' });
    if (action === 'set-tab') {
        runtime.activeTab = target.dataset.tab;
        runtime.activeContactId = null;
        render();
    }
    if (action === 'open-chat') {
        runtime.activeTab = 'chats';
        runtime.activeContactId = target.dataset.contactId;
        render();
    }
    if (action === 'back-to-chats') {
        runtime.activeContactId = null;
        render();
    }
    if (action === 'add-current-character') addCurrentCharacter();
    if (action === 'accept-incoming' || action === 'decline-incoming') {
        const accepted = action === 'accept-incoming';
        saveStore(resolveIncomingRequest(getStore(), target.dataset.contactId, accepted), { immediate: true });
        notify(accepted ? '已接受联系请求' : '已拒绝联系请求', accepted ? 'success' : 'info');
    }
    if (action === 'delete-memory') {
        saveStore(deleteMemory(getStore(), target.dataset.contactId, target.dataset.memoryId));
        notify('记忆已删除', 'success');
    }
}

function handleSubmit(event) {
    const form = event.target.closest('form[data-form]');
    if (!form) return;
    event.preventDefault();
    if (form.dataset.form === 'contact') submitContactForm(form);
    if (form.dataset.form === 'message') submitMessageForm(form);
}

function submitContactForm(form) {
    const data = new FormData(form);
    try {
        const result = addContact(getStore(), {
            name: data.get('name'),
            handle: data.get('handle'),
            profile: data.get('profile'),
            relationship: data.get('relationship'),
            channel: data.get('channel'),
        });
        saveStore(updateSyncState(result.store, {
            phase: 'pending',
            message: '联系请求等待正文结束后同步',
            lastError: '',
        }));
        runtime.activeTab = 'chats';
        runtime.activeContactId = result.contact.id;
        render();
        notify(result.created ? '联系请求已加入待同步队列' : '该联系人已经存在', result.created ? 'success' : 'info');
    } catch (error) {
        notify(error?.message || error, 'error');
    }
}

function submitMessageForm(form) {
    const data = new FormData(form);
    try {
        const next = appendUserMessage(getStore(), runtime.activeContactId, data.get('message'), getSettings());
        saveStore(updateSyncState(next, {
            phase: 'pending',
            message: '消息已记录，等待正文结束后同步',
            lastError: '',
        }));
        form.reset();
        notify(getSettings().autoSync ? '消息已记录，将在正文结束后同步' : '消息已记录，可点击立即同步', 'success');
    } catch (error) {
        notify(error?.message || error, 'error');
    }
}

function addCurrentCharacter() {
    const character = currentCharacterInput();
    if (!character.name) {
        notify('当前没有可读取的角色', 'error');
        return;
    }
    try {
        const result = addContact(getStore(), character);
        saveStore(updateSyncState(result.store, {
            phase: 'pending',
            message: '联系请求等待正文结束后同步',
            lastError: '',
        }));
        runtime.activeTab = 'chats';
        runtime.activeContactId = result.contact.id;
        render();
        notify(result.created ? '当前角色的联系请求已加入队列' : '当前角色已经在联系人中', 'success');
    } catch (error) {
        notify(error?.message || error, 'error');
    }
}

function handleChange(event) {
    const target = event.target;
    if (target.matches('[data-action="select-memory-contact"]')) {
        runtime.memoryContactId = target.value;
        render();
        return;
    }
    const form = target.closest('form[data-form="settings"]');
    if (!form) return;
    const data = new FormData(form);
    saveSettings({
        enabled: data.has('enabled'),
        autoSync: data.has('autoSync'),
        allowIncomingRequests: data.has('allowIncomingRequests'),
        allowProactiveMessages: data.has('allowProactiveMessages'),
        injectionEnabled: data.has('injectionEnabled'),
        injectionDepth: Number(data.get('injectionDepth')),
        responseLength: Number(data.get('responseLength')),
    });
    notify('设置已保存', 'success');
}

export function destroy() {
    clearTimeout(runtime.autoTimer);
    runtime.autoTimer = null;
    clearInjection();
    for (const dispose of runtime.disposers.splice(0)) {
        try { dispose(); } catch { /* no-op */ }
    }
    runtime.root?.remove();
    runtime.root = null;
    runtime.initialized = false;
    delete globalThis.worldlinePhone;
}

function initialize() {
    if (runtime.initialized) return;
    const context = getContext();
    if (!context) {
        console.warn('[世界通讯] SillyTavern 上下文尚未就绪');
        return;
    }
    const existing = document.getElementById(ROOT_ID);
    existing?.remove();
    runtime.initialized = true;
    createStaticUi();
    getSettings();
    getStore();
    registerEvents();
    refreshInjection();
    render();
    globalThis.worldlinePhone = {
        version: '0.2.0',
        open: openPhone,
        close: closePhone,
        sync: () => runSync({ force: true, reason: 'manual' }),
        destroy,
    };
    console.info('[世界通讯] 小手机扩展已加载');
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize, { once: true });
} else {
    initialize();
}
