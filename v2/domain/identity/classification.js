import { ErrorCodes, NexusError } from '../../core/errors.js';
import { deepClone, isPlainObject, normalizeStringArray } from '../../core/validation.js';
import { createRecord, updateRecord } from '../canonical/model.js';
import {
    ENTITY_TYPE_ALIASES,
    ENTITY_TYPE_LABELS,
    ENTITY_TYPE_PRIORITY,
    ENTITY_TYPES,
} from './constants.js';

const KEYWORDS = {
    location: {
        gate: 3, gates: 3, city: 3, town: 3, village: 3, forest: 3, mountain: 3, river: 3,
        castle: 3, tower: 3, temple: 3, inn: 3, tavern: 3, road: 3, bridge: 3, port: 3,
        harbor: 3, harbour: 3, island: 3, kingdom: 3, realm: 3, region: 3, valley: 3,
        cave: 3, dungeon: 3, room: 3, hall: 3, market: 3, square: 3, wall: 3, fortress: 3,
        keep: 3, palace: 3, shrine: 3, ruin: 3, ruins: 3, camp: 3, farm: 3, mill: 3,
        mine: 3, pass: 3, coast: 3, sea: 3, lake: 3, desert: 3, swamp: 3, jungle: 3,
        street: 3, alley: 3, district: 3, quarter: 3, province: 3, empire: 3, land: 2,
        world: 2, plane: 2, dimension: 2, north: 1, south: 1, east: 1, west: 1,
        northern: 1, southern: 1, eastern: 1, western: 1, entrance: 2, landmark: 2,
        building: 2, place: 2, location: 2, settlement: 2, outpost: 2, border: 2,
    },
    character: {
        person: 2, man: 2, woman: 2, boy: 2, girl: 2, child: 2, knight: 2, mage: 2,
        wizard: 2, sorcerer: 2, witch: 2, king: 2, queen: 2, prince: 2, princess: 2,
        lord: 2, lady: 2, captain: 2, guard: 2, soldier: 2, merchant: 2, thief: 2,
        priest: 2, cleric: 2, rogue: 2, warrior: 2, ranger: 2, bard: 2, scholar: 2,
        smith: 2, innkeeper: 2, farmer: 2, sailor: 2, pirate: 2, assassin: 2, spy: 2,
        character: 2, npc: 2, he: 1, she: 1, they: 1, his: 1, her: 1, their: 1,
        born: 1, father: 2, mother: 2, brother: 2, sister: 2, son: 2, daughter: 2,
        husband: 2, wife: 2, friend: 2, enemy: 2, rival: 2, mentor: 2, student: 2,
        apprentice: 2, servant: 2, master: 2, mistress: 2, doctor: 2, healer: 2,
        hunter: 2, cook: 2, maid: 2, butler: 2, noble: 2, peasant: 2, villager: 2,
        citizen: 2, leader: 2, chief: 2, boss: 2, villain: 2, hero: 2, heroine: 2,
        protagonist: 2, antagonist: 2,
    },
    organisation: {
        guild: 3, order: 2, council: 3, company: 3, army: 3, faction: 3, clan: 3,
        house: 2, family: 2, church: 3, organization: 3, organisation: 3, group: 2,
        team: 2, crew: 2, band: 2, cult: 3, sect: 3, brotherhood: 3, sisterhood: 3,
        league: 3, alliance: 3, union: 3, party: 2, government: 3, senate: 3,
        court: 2, academy: 3, school: 3, university: 3, hospital: 3, bank: 3,
        corporation: 3, business: 3, institution: 3,
    },
    item: {
        sword: 3, blade: 3, dagger: 3, axe: 3, bow: 2, arrow: 2, staff: 2, wand: 3,
        ring: 3, amulet: 3, necklace: 3, crown: 3, armor: 3, armour: 3, shield: 3,
        helmet: 3, potion: 3, elixir: 3, scroll: 3, book: 3, tome: 3, key: 3,
        map: 2, coin: 2, gem: 3, crystal: 3, orb: 3, artifact: 3, artefact: 3,
        relic: 3, weapon: 3, tool: 2, vehicle: 3, ship: 3, boat: 3, carriage: 3,
        cart: 2, lantern: 2, torch: 2, cloak: 2, robe: 2, boots: 2, gloves: 2,
        mask: 2, instrument: 2, device: 3, machine: 3,
    },
    creature: {
        dragon: 3, wolf: 3, bear: 3, lion: 3, tiger: 3, horse: 3, dog: 3, cat: 3,
        bird: 2, eagle: 3, raven: 3, snake: 3, serpent: 3, spider: 3, beast: 3,
        monster: 3, animal: 3, creature: 3, spirit: 3, ghost: 3, demon: 3, devil: 3,
        angel: 3, fairy: 3, fae: 3, goblin: 3, orc: 3, troll: 3, giant: 3,
        undead: 3, zombie: 3, vampire: 3, werewolf: 3, elemental: 3, familiar: 3,
        pet: 2, mount: 2,
    },
    concept: {
        magic: 3, law: 2, prophecy: 3, curse: 3, blessing: 3, idea: 2, theory: 2,
        element: 2, force: 2, time: 2, death: 2, love: 2, fear: 2, hope: 2,
        destiny: 3, fate: 3, honor: 2, honour: 2, justice: 2, chaos: 2, balance: 2,
        power: 2, knowledge: 2, truth: 2, lie: 2, secret: 2, oath: 2, promise: 2,
        debt: 2, concept: 3, principle: 2, energy: 2, soul: 2, mind: 2, dream: 2,
        memory: 2, life: 2,
    },
    event: {
        war: 3, battle: 3, festival: 3, ceremony: 3, ritual: 3, meeting: 2, treaty: 3,
        disaster: 3, eclipse: 3, wedding: 3, funeral: 3, coronation: 3, tournament: 3,
        quest: 3, journey: 2, expedition: 3, siege: 3, duel: 3, murder: 3, theft: 3,
        betrayal: 3, discovery: 2, revelation: 2, accident: 3, storm: 2, flood: 3,
        fire: 2, plague: 3, celebration: 3, gathering: 2, incident: 2, occurrence: 2,
    },
    system: {
        system: 3, network: 3, protocol: 3, language: 3, calendar: 3, currency: 3,
        government: 2, hierarchy: 3, economy: 3, religion: 2, pantheon: 3,
        cosmology: 3, technology: 3, infrastructure: 3, transport: 2, trade: 2,
        ruleset: 3, framework: 3, code: 2, algorithm: 3, interface: 2, database: 3,
        registry: 2, taxonomy: 3, classification: 2, measurement: 2, unit: 2,
    },
};

const NAME_SUFFIXES = {
    location: ['gate', 'gates', 'city', 'town', 'village', 'forest', 'mountain', 'river', 'castle', 'tower', 'temple', 'inn', 'tavern', 'road', 'bridge', 'port', 'harbor', 'harbour', 'island', 'kingdom', 'realm', 'region', 'valley', 'cave', 'dungeon', 'room', 'hall', 'market', 'square', 'wall', 'fortress', 'keep', 'palace', 'shrine', 'ruins', 'camp', 'farm', 'mill', 'mine', 'pass', 'coast', 'sea', 'lake', 'desert', 'swamp', 'jungle', 'street', 'alley', 'district', 'province', 'empire', 'land', 'world', 'plane', 'dimension', 'entrance', 'landmark', 'building', 'settlement', 'outpost', 'border'],
    organisation: ['guild', 'order', 'council', 'company', 'army', 'faction', 'clan', 'house', 'family', 'church', 'organization', 'organisation', 'group', 'team', 'crew', 'band', 'cult', 'sect', 'brotherhood', 'sisterhood', 'league', 'alliance', 'union', 'party', 'government', 'senate', 'court', 'academy', 'school', 'university', 'hospital', 'bank', 'corporation', 'business', 'institution'],
    item: ['sword', 'blade', 'dagger', 'axe', 'bow', 'arrow', 'staff', 'wand', 'ring', 'amulet', 'necklace', 'crown', 'armor', 'armour', 'shield', 'helmet', 'potion', 'elixir', 'scroll', 'book', 'tome', 'key', 'map', 'coin', 'gem', 'crystal', 'orb', 'artifact', 'artefact', 'relic', 'weapon', 'tool', 'vehicle', 'ship', 'boat', 'carriage', 'cart', 'lantern', 'torch', 'cloak', 'robe', 'boots', 'gloves', 'mask', 'instrument', 'device', 'machine'],
    creature: ['dragon', 'wolf', 'bear', 'lion', 'tiger', 'horse', 'dog', 'cat', 'bird', 'eagle', 'raven', 'snake', 'serpent', 'spider', 'beast', 'monster', 'animal', 'creature', 'spirit', 'ghost', 'demon', 'devil', 'angel', 'fairy', 'fae', 'goblin', 'orc', 'troll', 'giant', 'undead', 'zombie', 'vampire', 'werewolf', 'elemental', 'familiar', 'pet', 'mount'],
    concept: ['magic', 'law', 'prophecy', 'curse', 'blessing', 'idea', 'theory', 'element', 'force', 'time', 'death', 'love', 'fear', 'hope', 'destiny', 'fate', 'honor', 'honour', 'justice', 'chaos', 'balance', 'power', 'knowledge', 'truth', 'lie', 'secret', 'oath', 'promise', 'debt', 'concept', 'principle', 'energy', 'soul', 'mind', 'dream', 'memory', 'life'],
    event: ['war', 'battle', 'festival', 'ceremony', 'ritual', 'meeting', 'treaty', 'disaster', 'eclipse', 'wedding', 'funeral', 'coronation', 'tournament', 'quest', 'journey', 'expedition', 'siege', 'duel', 'murder', 'theft', 'betrayal', 'discovery', 'revelation', 'accident', 'storm', 'flood', 'fire', 'plague', 'celebration', 'gathering', 'incident', 'occurrence'],
    system: ['system', 'network', 'protocol', 'language', 'calendar', 'currency', 'government', 'hierarchy', 'economy', 'religion', 'pantheon', 'cosmology', 'technology', 'infrastructure', 'transport', 'trade', 'ruleset', 'framework', 'code', 'algorithm', 'interface', 'database', 'registry', 'taxonomy', 'classification', 'measurement', 'unit'],
};

const CHARACTER_TITLES = new Set([
    'sir', 'lady', 'lord', 'king', 'queen', 'prince', 'princess', 'captain', 'doctor',
    'master', 'mistress', 'duke', 'duchess', 'baron', 'baroness', 'elder', 'father',
    'mother', 'brother', 'sister', 'priest', 'priestess', 'wizard', 'mage', 'knight',
]);

const PHRASES = {
    location: ['located in', 'a place', 'a gate', 'a city', 'a town', 'a village', 'a forest', 'a mountain', 'a river', 'a castle', 'a tower', 'a temple', 'an inn', 'a tavern', 'a road', 'a bridge', 'a port', 'an island', 'a kingdom', 'a region', 'a valley', 'a cave', 'a dungeon', 'a room', 'a hall', 'a market', 'a square', 'a wall', 'a fortress', 'a keep', 'a palace', 'a shrine', 'ruins', 'a camp', 'a mine', 'a pass', 'a coast', 'a lake', 'a desert', 'a swamp', 'a jungle', 'a street', 'an alley', 'a district', 'a province', 'an empire'],
    character: ['he is', 'she is', 'they are', 'a man', 'a woman', 'a person', 'a young man', 'a young woman', 'a knight', 'a mage', 'a wizard', 'a soldier', 'a merchant', 'a thief', 'a priest', 'a child', 'a boy', 'a girl'],
    organisation: ['a guild', 'an order', 'a council', 'a company', 'an army', 'a faction', 'a clan', 'a house', 'a family', 'a church', 'an organization', 'an organisation', 'a group', 'a team', 'a crew', 'a band', 'a cult', 'a sect', 'a brotherhood', 'a sisterhood', 'a league', 'an alliance', 'a union', 'a party', 'a government', 'a senate', 'a court', 'an academy', 'a school', 'a university', 'a hospital', 'a bank', 'a corporation', 'a business'],
    item: ['a sword', 'a blade', 'a ring', 'an amulet', 'a crown', 'a potion', 'a book', 'a key', 'a gem', 'a crystal', 'an orb', 'an artifact', 'an artefact', 'a relic', 'a weapon', 'a tool', 'a ship', 'a boat'],
    creature: ['a dragon', 'a wolf', 'a beast', 'a monster', 'an animal', 'a creature', 'a spirit', 'a ghost', 'a demon', 'an angel', 'a fairy', 'a goblin', 'an orc', 'a troll', 'a giant', 'an undead', 'a vampire', 'a werewolf'],
    concept: ['a concept', 'an idea', 'a theory', 'a prophecy', 'a curse', 'a blessing', 'a law', 'a principle', 'an element', 'a force', 'a destiny', 'a fate'],
    event: ['a war', 'a battle', 'a festival', 'a ceremony', 'a ritual', 'a meeting', 'a treaty', 'a disaster', 'an eclipse', 'a wedding', 'a funeral', 'a coronation', 'a tournament', 'a quest', 'a journey', 'an expedition', 'a siege', 'a duel', 'a murder', 'a theft', 'a betrayal', 'a discovery', 'a revelation', 'an accident', 'a storm', 'a flood', 'a plague', 'a celebration', 'a gathering'],
    system: ['a system', 'a network', 'a protocol', 'a language', 'a calendar', 'a currency', 'a government', 'an economy', 'a religion', 'a pantheon', 'a cosmology', 'a technology', 'an infrastructure', 'a transport', 'a trade', 'a ruleset', 'a framework'],
};

export function normalizeEntityType(value, { source = 'explicit', confidence = 1, label = '', metadata = {} } = {}) {
    const raw = String(value ?? '').trim();
    const lower = raw.toLowerCase();
    const safeConfidence = Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 1;
    const baseMetadata = { ...(isPlainObject(metadata) ? metadata : {}), originalEntityType: raw };
    if (!raw) {
        return {
            entityType: 'custom',
            classification: { source, confidence: Math.min(safeConfidence, 0.2), label: label || '', metadata: baseMetadata },
        };
    }
    const known = ENTITY_TYPE_ALIASES[lower];
    if (known) {
        return {
            entityType: known,
            classification: {
                source,
                confidence: safeConfidence,
                label: label || ENTITY_TYPE_LABELS[known],
                metadata: baseMetadata,
            },
        };
    }
    return {
        entityType: 'custom',
        classification: {
            source,
            confidence: safeConfidence,
            label: label || raw,
            metadata: baseMetadata,
        },
    };
}

export function normalizeMention(text) {
    let value = String(text ?? '').toLowerCase().normalize('NFKC').trim();
    value = value.replace(/['’]s\b/g, '');
    value = value.replace(/[^\p{L}\p{N}\s]/gu, ' ');
    value = value.replace(/\s+/g, ' ').trim();
    value = value.replace(/^(the|a|an)\s+/i, '');
    return value;
}

export function tokenizeMention(text) {
    const normalized = normalizeMention(text);
    return normalized ? normalized.split(' ').filter(Boolean) : [];
}

function scoreKeywords(text, tokens, keywordMap) {
    let score = 0;
    const matched = [];
    for (const [keyword, weight] of Object.entries(keywordMap)) {
        if (keyword.includes(' ')) {
            if (text.includes(keyword)) {
                score += weight;
                matched.push(keyword);
            }
        } else if (tokens.has(keyword)) {
            score += weight;
            matched.push(keyword);
        }
    }
    return { score, matched };
}

export function inferEntityClassification({ name = '', description = '', context = '', explicitType = null, source = 'inferred', label = '', metadata = {} } = {}) {
    if (explicitType !== null && explicitType !== undefined && String(explicitType).trim() !== '') {
        return normalizeEntityType(explicitType, {
            source: source === 'inferred' ? 'explicit' : source,
            confidence: 1,
            label,
            metadata,
        });
    }
    const nameText = String(name ?? '');
    const descriptionText = String(description ?? '');
    const contextText = String(context ?? '');
    const text = `${nameText} ${descriptionText} ${contextText}`.toLowerCase();
    const tokens = new Set(tokenizeMention(text));
    const nameTokens = tokenizeMention(nameText);
    const firstToken = nameTokens[0] || '';
    const lastToken = nameTokens[nameTokens.length - 1] || '';
    const scores = {};
    const matched = {};
    for (const type of ENTITY_TYPE_PRIORITY) {
        const keywordResult = scoreKeywords(text, tokens, KEYWORDS[type] || {});
        let score = keywordResult.score;
        const reasons = [...keywordResult.matched];
        if (lastToken && (NAME_SUFFIXES[type] || []).includes(lastToken)) {
            score += 4;
            reasons.push(`suffix:${lastToken}`);
        }
        if (type === 'character' && firstToken && CHARACTER_TITLES.has(firstToken)) {
            score += 3;
            reasons.push(`title:${firstToken}`);
        }
        for (const phrase of PHRASES[type] || []) {
            if (text.includes(phrase)) {
                score += 2;
                reasons.push(`phrase:${phrase}`);
            }
        }
        scores[type] = score;
        matched[type] = reasons;
    }
    let bestType = null;
    let bestScore = 0;
    for (const type of ENTITY_TYPE_PRIORITY) {
        if (scores[type] > bestScore) {
            bestScore = scores[type];
            bestType = type;
        }
    }
    if (!bestType || bestScore <= 0) {
        return {
            entityType: 'custom',
            classification: {
                source: 'default',
                confidence: 0.2,
                label: label || 'Unclassified',
                metadata: {
                    ...(isPlainObject(metadata) ? metadata : {}),
                    inferredFrom: { name: nameText, description: descriptionText, context: contextText },
                    scores,
                },
            },
        };
    }
    return {
        entityType: bestType,
        classification: {
            source,
            confidence: Math.min(0.95, 0.5 + bestScore * 0.08),
            label: label || ENTITY_TYPE_LABELS[bestType],
            metadata: {
                ...(isPlainObject(metadata) ? metadata : {}),
                inferredFrom: { name: nameText, description: descriptionText, context: contextText },
                scores,
                matched: matched[bestType],
            },
        },
    };
}

export function classifyEntity(entity, options = {}) {
    if (!isPlainObject(entity)) throw new NexusError('Entity must be a plain object', { code: ErrorCodes.VALIDATION_ERROR });
    const existingType = typeof entity.entityType === 'string' ? entity.entityType : '';
    const existingClass = isPlainObject(entity.classification) ? entity.classification : {};
    if (!options.force && existingType && ['user', 'explicit'].includes(existingClass.source)) {
        return entity;
    }
    let result;
    if (options.explicitType !== undefined && options.explicitType !== null && String(options.explicitType).trim() !== '') {
        result = normalizeEntityType(options.explicitType, {
            source: options.source || 'explicit',
            confidence: options.confidence ?? 1,
            label: options.label || '',
            metadata: options.metadata || {},
        });
    } else {
        result = inferEntityClassification({
            name: options.name ?? entity.name,
            description: options.description ?? entity.description,
            context: options.context ?? '',
            explicitType: null,
            source: options.source || 'inferred',
            label: options.label || '',
            metadata: options.metadata || {},
        });
    }
    if (entity.type === 'entity' && entity.id) {
        if (entity.entityType === result.entityType && existingClass.source === result.classification.source && existingClass.confidence === result.classification.confidence && existingClass.label === result.classification.label) {
            return entity;
        }
        return updateRecord(entity, {
            entityType: result.entityType,
            classification: result.classification,
        }, {
            now: options.now ?? Date.now(),
            reason: options.reason || 'entity classification',
            changedBy: options.changedBy || result.classification.source,
        });
    }
    return { ...entity, entityType: result.entityType, classification: result.classification };
}

export function createEntity(data = {}, { now = Date.now() } = {}) {
    if (!isPlainObject(data)) throw new NexusError('Entity data must be a plain object', { code: ErrorCodes.VALIDATION_ERROR });
    const explicitType = data.entityType;
    const rawClass = isPlainObject(data.classification) ? data.classification : {};
    let result;
    if (explicitType !== undefined && explicitType !== null && String(explicitType).trim() !== '') {
        result = normalizeEntityType(explicitType, {
            source: typeof rawClass.source === 'string' ? rawClass.source : 'explicit',
            confidence: rawClass.confidence ?? 1,
            label: rawClass.label || '',
            metadata: rawClass.metadata || {},
        });
    } else {
        result = inferEntityClassification({
            name: data.name,
            description: data.description,
            context: data.context,
            source: 'inferred',
        });
    }
    const recordData = {
        ...data,
        entityType: result.entityType,
        classification: result.classification,
    };
    delete recordData.context;
    return createRecord('entity', recordData, { now });
}

export function updateEntityClassification(entity, entityType, { source = 'user', label = '', confidence = 1, metadata = {}, now = Date.now(), reason = 'manual classification', changedBy = 'user' } = {}) {
    if (!isPlainObject(entity)) throw new NexusError('Entity must be a plain object', { code: ErrorCodes.VALIDATION_ERROR });
    const result = normalizeEntityType(entityType, { source, confidence, label, metadata });
    if (entity.type === 'entity' && entity.id) {
        return updateRecord(entity, {
            entityType: result.entityType,
            classification: result.classification,
        }, { now, reason, changedBy });
    }
    return { ...entity, entityType: result.entityType, classification: result.classification };
}

export function getEntityIdentityProfile(entity) {
    if (!isPlainObject(entity)) throw new NexusError('Entity must be a plain object', { code: ErrorCodes.VALIDATION_ERROR });
    const names = [];
    const add = (text, kind, confidence) => {
        const value = String(text ?? '').trim();
        if (!value) return;
        names.push({ text: value, kind, confidence, normalized: normalizeMention(value) });
    };
    add(entity.name, 'name', 1);
    for (const alias of normalizeStringArray(entity.aliases)) add(alias, 'alias', 0.95);
    for (const title of normalizeStringArray(entity.titles)) add(title, 'title', 0.85);
    for (const reference of normalizeStringArray(entity.references)) add(reference, 'reference', 0.75);
    for (const pronoun of normalizeStringArray(entity.pronouns)) add(pronoun, 'pronoun', 0.35);
    return {
        id: entity.id,
        name: entity.name,
        entityType: entity.entityType,
        classification: isPlainObject(entity.classification) ? deepClone(entity.classification) : {},
        aliases: normalizeStringArray(entity.aliases),
        titles: normalizeStringArray(entity.titles),
        pronouns: normalizeStringArray(entity.pronouns),
        references: normalizeStringArray(entity.references),
        names,
    };
}

export { ENTITY_TYPES };
