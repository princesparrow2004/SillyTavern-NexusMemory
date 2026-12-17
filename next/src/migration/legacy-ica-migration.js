function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function clone(value) {
    return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

export function mapLegacyIcaSettings(legacy = {}) {
    if (!isPlainObject(legacy)) return {};
    const mapped = {};
    const booleanKeys = ['enabled', 'caseSensitive', 'exactWordMatch', 'showNameHighlight', 'autoScanCharacterCards'];
    const scalarKeys = ['everyNth', 'avatarSize', 'avatarWidth', 'avatarHeight', 'avatarShape', 'nameMatch', 'displayFrequency', 'messageScope', 'maxImageBytes'];
    for (const key of booleanKeys) if (typeof legacy[key] === 'boolean') mapped[key] = legacy[key];
    for (const key of scalarKeys) if (legacy[key] !== undefined && legacy[key] !== null) mapped[key] = legacy[key];

    if (mapped.messageScope === 'ai') mapped.messageScope = 'assistant';
    if (mapped.displayFrequency === 'active_scene') mapped.displayFrequency = 'active-scene';
    if (legacy.badgeShape && !legacy.avatarShape) mapped.avatarShape = legacy.badgeShape;

    if (typeof legacy.defaultAvatarsOnly === 'boolean') {
        mapped.avatarMode = legacy.defaultAvatarsOnly ? 'default-only' : 'mapped';
    } else if (legacy.avatarMode === 'mapped' || legacy.avatarMode === 'default-only') {
        mapped.avatarMode = legacy.avatarMode;
    }
    const legacyVariant = String(legacy.variantMode || 'default');
    if (legacyVariant === 'alt') mapped.variantMode = 'alternate';
    else if (legacyVariant === 'auto') {
        mapped.variantMode = 'default';
        mapped.variantStrategy = 'triggered';
    } else mapped.variantMode = legacyVariant;
    if (legacy.variantStrategy && ['default', 'manual', 'triggered'].includes(legacy.variantStrategy)) {
        mapped.variantStrategy = legacy.variantStrategy;
    }
    if (isPlainObject(legacy.characters)) mapped.characters = clone(legacy.characters);
    return mapped;
}

export async function migrateLegacyIcaSettings({
    context,
    settingsRepository,
    platform,
    store,
    avatarRegistry,
} = {}) {
    if (!context || !settingsRepository || !platform || !store || !avatarRegistry) {
        throw new TypeError('Legacy ICA migration dependencies are incomplete');
    }
    const legacy = context.extensionSettings?.nexusMemoryInlineAvatars;
    if (!isPlainObject(legacy)) return { settingsMapped: false, assetsImported: 0, skipped: 'no-v1-ica-settings' };

    let settingsMapped = false;
    if (settingsRepository.get('migrations.v1IcaSettingsMapped') !== true) {
        await settingsRepository.update({
            ica: mapLegacyIcaSettings(legacy),
            migrations: { v1IcaSettingsMapped: true },
        });
        settingsMapped = true;
    }

    const scopeId = platform.getActiveScope()?.id;
    if (!scopeId) return { settingsMapped, assetsImported: 0, skipped: 'no-active-chat' };
    const migrationState = await store.loadEngineState(scopeId, 'ica-legacy-import');
    if (migrationState?.completed === true) {
        return { settingsMapped, assetsImported: 0, skipped: 'already-imported-for-chat' };
    }
    const imported = await avatarRegistry.importLegacySettings(scopeId, legacy);
    await store.saveEngineState(scopeId, 'ica-legacy-import', {
        version: 1,
        scopeId,
        completed: true,
        imported: imported.imported,
        ignored: imported.ignored,
        completedAt: Date.now(),
    });
    return { settingsMapped, assetsImported: imported.imported, ignored: imported.ignored, warnings: imported.warnings };
}
